import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {buildMarriottDirectResultsUrl,validMarriottPublicQuery,type MarriottPublicQuery} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {settleMarriottDirectResult} from '../../packages/browser-extension/src/hotel/marriott-result-settling.js';
import {marriottPublicPriceUrlsEquivalent} from '../../packages/browser-extension/src/hotel/marriott-price-url-change.js';
import {marriottResultsCatalogPage} from './marriott-results-catalog-page.js';
import {validMarriottResultsCatalogPage,type MarriottResultsCatalogPageResult} from './marriott-results-catalog-protocol.js';
export interface MarriottResultsCatalogRequest {source:'marriott';profile:string;query:MarriottPublicQuery;nonce:string}
export type MarriottResultsCatalogOutcome='cataloged'|'insufficient-reserve'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type MarriottResultsCatalogStage='initialize'|'navigation'|'settle'|'initial'|'late-wait'|'late'|'cleanup'|'complete';
export interface MarriottResultsCatalogSample {phase:'initial'|'late';elapsedMs:number;catalog:MarriottResultsCatalogPageResult}
export interface MarriottResultsCatalogResult {kind:'marriott-results-catalog-v1';source:'marriott';profile:string;outcome:MarriottResultsCatalogOutcome;stage:MarriottResultsCatalogStage;elapsedMs:number;samples:MarriottResultsCatalogSample[];cleanupComplete:boolean}
const outcomes:MarriottResultsCatalogOutcome[]=['cataloged','insufficient-reserve','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:MarriottResultsCatalogStage[]=['initialize','navigation','settle','initial','late-wait','late','cleanup','complete'];
export function validMarriottResultsCatalogRequest(value:unknown):value is MarriottResultsCatalogRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='marriott'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&exactKeys(value.query,['destination','checkIn','checkOut','adults'])&&validMarriottPublicQuery(value.query as unknown as MarriottPublicQuery)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validMarriottResultsCatalogResult(value:unknown,request:{source:'marriott';profile:string}):value is MarriottResultsCatalogResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','samples','cleanupComplete'])||value.kind!=='marriott-results-catalog-v1'||value.source!==request.source||value.source!=='marriott'||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!outcomes.includes(value.outcome as MarriottResultsCatalogOutcome)||!stages.includes(value.stage as MarriottResultsCatalogStage)||!Number.isInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>70000||!Array.isArray(value.samples)||value.samples.length>2||typeof value.cleanupComplete!=='boolean')return false;
 let previous=0;
 for(let i=0;i<value.samples.length;i++){
  const sample=value.samples[i];if(!exactKeys(sample,['phase','elapsedMs','catalog'])||sample.phase!==(i===0?'initial':'late')||!Number.isInteger(sample.elapsedMs)||Number(sample.elapsedMs)<previous||Number(sample.elapsedMs)>Math.min(Number(value.elapsedMs),60000)||!validMarriottResultsCatalogPage(sample.catalog)||sample.catalog.state!=='ready')return false;previous=Number(sample.elapsedMs);
 }
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 if(['cleanup-failed','cancelled'].includes(String(value.outcome))&&value.samples.length!==0)return false;
 if(value.outcome==='cataloged'?!(value.cleanupComplete&&value.stage==='complete'&&value.samples.length===2):value.stage==='complete'||value.samples.length>1)return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=65536;
}
class CatalogFailure extends Error {constructor(readonly outcome:MarriottResultsCatalogOutcome){super(outcome);}}
export async function performMarriottResultsCatalog(request:MarriottResultsCatalogRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<MarriottResultsCatalogResult> {
 if(!validMarriottResultsCatalogRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+60000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,60000);
 const result:MarriottResultsCatalogResult={kind:'marriott-results-catalog-v1',source:'marriott',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,samples:[],cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined;
 const elapsed=()=>Math.min(70000,Math.max(0,Math.round(Date.now()-started)));
 const check=(end=deadline)=>{if(signal.aborted)throw new CatalogFailure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new CatalogFailure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,limit:number,end=deadline):Promise<T>=>{check(end);const budget=Math.min(limit,end-Date.now(),deadline-Date.now());if(budget<=0)throw new CatalogFailure('timeout');const value=await hotelBounded(operation(),budget,controller.signal);check(end);return value;};
 const pause=async(delay:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{await read(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,delay);}),deadline-Date.now());}finally{clearTimeout(timer);}};
 const lateWake=async(delay:number)=>{
  const alarms=api.alarms;if(!alarms){await pause(delay);return;}
  const name='marriott-results-catalog-late-'+request.nonce;let wake=()=>{},timer:ReturnType<typeof setTimeout>|undefined,scheduled=false;
  const fired=new Promise<void>(resolve=>{wake=resolve;});const listener=(alarm:{name:string})=>{if(alarm.name===name)wake();};alarms.onAlarm.addListener(listener);
  try{
   await alarms.create(name,{when:Date.now()+delay});scheduled=true;
   await read(()=>Promise.race([fired,new Promise<void>(resolve=>{timer=setTimeout(resolve,delay);})]),deadline-Date.now());
  }finally{
   clearTimeout(timer);alarms.onAlarm.removeListener(listener);if(scheduled)await alarms.clear(name);
  }
 };
 try{
  owner=new HotelTabs(api,controller.signal,'marriott');await read(()=>owner!.initialize(),6000);
  result.stage='navigation';id=await read(()=>owner!.openMarriottResults(request.query),8000);
  result.stage='settle';const original=await read(()=>settleMarriottDirectResult(owner!,id!,request.query,deadline,controller.signal),8000);
  if(!marriottPublicPriceUrlsEquivalent(buildMarriottDirectResultsUrl(request.query),original.href))throw new CatalogFailure('context-changed');
  const guard=async()=>{const pin=await read(()=>owner!.marriottDestinationDocument(id!,original,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,deadline-2000),6500,deadline-2000);if(!pin||pin.documentId!==original.documentId)throw new CatalogFailure('context-changed');};
  const sample=async(phase:'initial'|'late'):Promise<MarriottResultsCatalogSample>=>{
   await guard();const budget=Math.min(8000,deadline-Date.now()-8500);if(budget<4000)throw new CatalogFailure('insufficient-reserve');
   const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottResultsCatalogPage,args:[original.href]}),budget,deadline-8500);
   const row=rows.length===1?rows[0]:undefined;if(row?.documentId!==original.documentId)throw new CatalogFailure('context-changed');
   if(!validMarriottResultsCatalogPage(row.result))throw new CatalogFailure('invalid-response');if(row.result.state!=='ready')throw new CatalogFailure('context-changed');
   await guard();check(deadline-2000);return {phase,elapsedMs:elapsed(),catalog:row.result};
  };
  result.stage='initial';result.samples.push(await sample('initial'));
  result.stage='late-wait';const delay=started+30000-Date.now();if(delay>0)await lateWake(delay);
  result.stage='late';check();if(deadline-Date.now()<23000)throw new CatalogFailure('insufficient-reserve');
  result.samples.push(await sample('late'));result.outcome='cataloged';
 }catch(error){result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof CatalogFailure?error.outcome:error instanceof HotelFlowError?(error.reason==='site-changed'?'context-changed':['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as MarriottResultsCatalogOutcome:'network-error'):'network-error';}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';result.samples=[];}
 else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';result.samples=[];}
 else if(result.outcome==='cataloged')result.stage='complete';
 result.elapsedMs=elapsed();return result;
}
