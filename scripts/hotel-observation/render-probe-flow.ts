import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {hyattPublicResultsUrl,hyattPublicQueryUrl,validHyattPublicQuery,type HyattPublicQuery} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import {renderProbePage,type RenderProbePageResult,type RenderProbeSnapshot,type RenderProbeVisibility,type RenderProbeReadiness} from './render-probe-page.js';

export interface RenderProbeRequest {source:'hyatt';profile:string;query:HyattPublicQuery;nonce:string}
export type RenderProbeOutcome='sampled'|'state-absent'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type RenderProbeStage='initialize'|'navigation'|'settle'|'arm'|'sample-2000'|'sample-10000'|'cleanup'|'complete';
interface Timing {dispatchedAtMs:number;returnedAtMs:number;roundTripMs:number}
export interface RenderProbeArm extends Timing {invoked:true;present:boolean;visibilityState:RenderProbeVisibility;readyState:RenderProbeReadiness}
export interface RenderProbeSample extends Timing,RenderProbeSnapshot {requestedAtMs:2000|10000}
export interface RenderProbeResult {kind:'hotel-render-probe-v1';source:'hyatt';profile:string;outcome:RenderProbeOutcome;stage:RenderProbeStage;elapsedMs:number;arm:RenderProbeArm|null;samples:RenderProbeSample[];cleanupComplete:boolean}
const outcomes:RenderProbeOutcome[]=['sampled','state-absent','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:RenderProbeStage[]=['initialize','navigation','settle','arm','sample-2000','sample-10000','cleanup','complete'];
const ms=(value:unknown):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=60000;
const environment=(value:Record<string,unknown>)=>['visible','hidden','unknown'].includes(String(value.visibilityState))&&['loading','interactive','complete','unknown'].includes(String(value.readyState));
const timing=(value:Record<string,unknown>)=>ms(value.dispatchedAtMs)&&ms(value.returnedAtMs)&&ms(value.roundTripMs)&&value.returnedAtMs>=value.dispatchedAtMs&&value.roundTripMs===value.returnedAtMs-value.dispatchedAtMs;
const snapshot=(value:Record<string,unknown>)=>typeof value.present==='boolean'&&typeof value.rafFired==='boolean'&&typeof value.timerFired==='boolean'&&environment(value)&&
 (value.rafFired?ms(value.rafFirstMs):value.rafFirstMs===null)&&(value.timerFired?ms(value.timerFirstMs):value.timerFirstMs===null)&&
 (value.present||!value.rafFired&&!value.timerFired);
function validPage(value:unknown):value is RenderProbePageResult {
 return exactKeys(value,['state','present','rafFired','rafFirstMs','timerFired','timerFirstMs','visibilityState','readyState'])&&snapshot(value)&&
 ['armed','sampled','state-absent','context-changed','state-conflict'].includes(String(value.state))&&value.present===['armed','sampled'].includes(String(value.state))&&
 (!value.present||value.visibilityState!=='unknown'&&['interactive','complete'].includes(String(value.readyState)));
}
export function validRenderProbeRequest(value:unknown):value is RenderProbeRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validHyattPublicQuery(value.query)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validRenderProbeResult(value:unknown,request:{source:'hyatt';profile:string}):value is RenderProbeResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','arm','samples','cleanupComplete'])||value.kind!=='hotel-render-probe-v1'||value.source!==request.source||value.source!=='hyatt'||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!outcomes.includes(value.outcome as RenderProbeOutcome)||!stages.includes(value.stage as RenderProbeStage)||!ms(value.elapsedMs)||typeof value.cleanupComplete!=='boolean'||!Array.isArray(value.samples)||value.samples.length>2)return false;
 const arm=value.arm;if(arm!==null&&(!exactKeys(arm,['invoked','present','visibilityState','readyState','dispatchedAtMs','returnedAtMs','roundTripMs'])||arm.invoked!==true||typeof arm.present!=='boolean'||!environment(arm)||!timing(arm)||Number(arm.returnedAtMs)>value.elapsedMs))return false;
 let previous=arm===null?0:Number(arm.returnedAtMs);
 for(const [index,sample] of value.samples.entries()){
  if(arm===null||!exactKeys(sample,['requestedAtMs','dispatchedAtMs','returnedAtMs','roundTripMs','present','rafFired','rafFirstMs','timerFired','timerFirstMs','visibilityState','readyState'])||sample.requestedAtMs!==[2000,10000][index]||!timing(sample)||!snapshot(sample)||Number(sample.dispatchedAtMs)<previous||Number(sample.dispatchedAtMs)<Number(arm.dispatchedAtMs)+Number(sample.requestedAtMs)||Number(sample.returnedAtMs)>value.elapsedMs)return false;
  previous=Number(sample.returnedAtMs);
 }
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 return value.outcome==='sampled'?value.cleanupComplete&&value.stage==='complete'&&arm!==null&&arm.present===true&&value.samples.length===2&&value.samples.every(sample=>sample.present&&sample.visibilityState!=='unknown'&&['interactive','complete'].includes(sample.readyState)):value.stage!=='complete';
}

class ProbeFailure extends Error {constructor(readonly outcome:RenderProbeOutcome){super(outcome);}}
export async function performRenderProbe(request:RenderProbeRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<RenderProbeResult> {
 if(!validRenderProbeRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+45000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,45000);
 const result:RenderProbeResult={kind:'hotel-render-probe-v1',source:'hyatt',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,arm:null,samples:[],cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined;
 const elapsed=()=>Math.min(60000,Math.max(0,Math.round(Date.now()-started)));
 const check=(end=deadline)=>{if(signal.aborted)throw new ProbeFailure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new ProbeFailure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,budget:number,end=deadline):Promise<T>=>{check(end);const budgetMs=Math.min(budget,end-Date.now(),deadline-Date.now());if(budgetMs<=0)throw new ProbeFailure('timeout');const value=await hotelBounded(operation(),budgetMs,controller.signal);check(end);return value;};
 const pause=async(delay:number,end=deadline)=>{check(end);let timer:ReturnType<typeof setTimeout>|undefined;try{await read(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,delay);}),end-Date.now(),end);}finally{clearTimeout(timer);}};
 type Pin={href:string;documentId:string};
 const tab=async(end=deadline)=>{const current=await read(()=>api.tabs.get(id!),2000,end);if(!current||current.id!==id)throw new ProbeFailure('context-changed');return current;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  const before=await tab(end);if(before.pendingUrl||typeof before.url!=='string'||before.url===''||before.url==='about:blank'){if(original)throw new ProbeFailure('context-changed');return null;}
  if(!hyattPublicQueryUrl(before.url,request.query)||original&&before.url!==original.href)throw new ProbeFailure('context-changed');const href=before.url!;
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[href]}),2500,end);
  const row=rows.length===1?rows[0]:undefined;if(!row?.documentId||!['ready','loading','untrusted'].includes(String(row.result))||original&&row.documentId!==original.documentId)throw new ProbeFailure('context-changed');
  const after=await tab(end);if(after.pendingUrl||after.url!==href||row.result!=='ready'){if(original)throw new ProbeFailure('context-changed');return null;}
  return {href,documentId:row.documentId};
 };
 try{
  owner=new HotelTabs(api,controller.signal,'hyatt');await read(()=>owner!.initialize(),6000);
  result.stage='navigation';id=await read(()=>owner!.openHyattResults(request.query),8000);
  result.stage='settle';const settleEnd=Math.min(deadline,Date.now()+12000);let previous:Pin|null=null,original:Pin|null=null;
  while(Date.now()<settleEnd){const found=await pin(undefined,settleEnd);if(found&&previous&&found.href===previous.href&&found.documentId===previous.documentId){original=found;break;}previous=found;await pause(Math.min(250,Math.max(1,settleEnd-Date.now())),settleEnd);}
  if(!original)throw new ProbeFailure('timeout');
  const measurement=async(action:'arm'|'sample'|'final')=>{
   await pin(original!);let dispatchedAtMs=0;
   const rows=await read(()=>{dispatchedAtMs=elapsed();return api.scripting.executeScript({target:{tabId:id!,documentIds:[original!.documentId]},injectImmediately:true,world:'ISOLATED',func:renderProbePage,args:[original!.href,request.nonce,action]});},2500);
   const returnedAtMs=elapsed(),row=rows.length===1?rows[0]:undefined;
   if(row?.documentId!==original!.documentId)throw new ProbeFailure('context-changed');if(!validPage(row.result))throw new ProbeFailure('invalid-response');
   const timing={dispatchedAtMs,returnedAtMs,roundTripMs:returnedAtMs-dispatchedAtMs},page=row.result;
   if(action==='arm')result.arm={...timing,invoked:true,present:page.present,visibilityState:page.visibilityState,readyState:page.readyState};
   else {const {state,...snapshot}=page;result.samples.push({...timing,...snapshot,requestedAtMs:action==='sample'?2000:10000});}
   await pin(original!);
   if(page.state==='state-absent')throw new ProbeFailure('state-absent');if(page.state==='context-changed')throw new ProbeFailure('context-changed');if(page.state!==(action==='arm'?'armed':'sampled'))throw new ProbeFailure('invalid-response');
  };
  result.stage='arm';await measurement('arm');
  for(const requested of [2000,10000] as const){
   result.stage=requested===2000?'sample-2000':'sample-10000';const target=started+result.arm!.dispatchedAtMs+requested;
   if(Date.now()<target)await pause(target-Date.now());check();await measurement(requested===2000?'sample':'final');
  }
  result.outcome='sampled';
 }catch(error){result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof ProbeFailure?error.outcome:error instanceof HotelFlowError?(['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as RenderProbeOutcome:'network-error'):'network-error';}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';}else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';}else if(result.outcome==='sampled')result.stage='complete';
 result.elapsedMs=elapsed();return result;
}
