import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {buildMarriottDirectResultsUrl} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {settleMarriottDirectResult} from '../../packages/browser-extension/src/hotel/marriott-result-settling.js';
import {marriottPublicPriceUrlsEquivalent} from '../../packages/browser-extension/src/hotel/marriott-price-url-change.js';
import {marriottPublicPricePage} from '../../packages/browser-extension/src/hotel/marriott-public-price-page.js';
import {validMarriottPublicPricePage,type MarriottPublicPricePage} from '../../packages/browser-extension/src/hotel/marriott-public-price-protocol.js';
import {marriottLifecycleGuard,marriottLifecyclePage} from './marriott-lifecycle-page.js';
import {validMarriottLifecyclePage,validMarriottPriceProjection,type MarriottPriceProjection} from './marriott-lifecycle-protocol.js';
import {validMarriottT1LifecycleRequest,type MarriottT1LifecycleOutcome,type MarriottT1LifecyclePhase,type MarriottT1LifecycleRequest,type MarriottT1LifecycleResult,type MarriottT1LifecycleSample} from './marriott-t1-lifecycle-protocol.js';

export const marriottT1LifecycleOperationMs=145000;
class Failure extends Error {constructor(readonly outcome:MarriottT1LifecycleOutcome){super(outcome);}}

export async function performMarriottT1Lifecycle(request:MarriottT1LifecycleRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<MarriottT1LifecycleResult> {
 if(!validMarriottT1LifecycleRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+marriottT1LifecycleOperationMs,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,marriottT1LifecycleOperationMs);
 const result:MarriottT1LifecycleResult={kind:'marriott-t1-lifecycle-v1',source:'marriott',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,samples:[],documentReplacements:0,cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined;
 const elapsed=()=>Math.min(150000,Math.max(0,Math.round(Date.now()-started)));
 const check=(end=deadline)=>{if(signal.aborted)throw new Failure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new Failure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,limit:number,end=deadline):Promise<T>=>{check(end);const budget=Math.min(limit,end-Date.now(),deadline-Date.now());if(budget<=0)throw new Failure('timeout');const value=await hotelBounded(operation(),budget,controller.signal);check(end);return value;};
 const pause=async(ms:number)=>{
  if(ms<=0)return;const alarms=api.alarms;if(!alarms){let timer:ReturnType<typeof setTimeout>|undefined;try{await read(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,ms);}),ms+1000);}finally{clearTimeout(timer);}return;}
  const name=`marriott-t1-lifecycle-${request.nonce}-${result.samples.length}`;let wake=()=>{},timer:ReturnType<typeof setTimeout>|undefined,scheduled=false;
  const fired=new Promise<void>(resolve=>{wake=resolve;});const listener=(alarm:{name:string})=>{if(alarm.name===name)wake();};alarms.onAlarm.addListener(listener);
  try{await alarms.create(name,{when:Date.now()+ms});scheduled=true;await read(()=>Promise.race([fired,new Promise<void>(resolve=>{timer=setTimeout(resolve,ms);})]),ms+1000);}
  finally{clearTimeout(timer);alarms.onAlarm.removeListener(listener);if(scheduled)await alarms.clear(name);}
 };
 const expectedHref=buildMarriottDirectResultsUrl(request.query);if(!expectedHref)throw new HotelFlowError('site-changed');
 let pin:{documentId:string;href:string};
 const repin=async():Promise<void>=>{
  if(result.documentReplacements!==0)throw new Failure('document-replaced');
  const first=await read(()=>owner!.marriottDestinationDocument(id!,undefined,'initial-pin',undefined,marriottPublicPriceUrlsEquivalent,deadline-8000),6500,deadline-8000);
  const second=await read(()=>owner!.marriottDestinationDocument(id!,undefined,'initial-pin',undefined,marriottPublicPriceUrlsEquivalent,deadline-8000),6500,deadline-8000);
  if(!first||!second||first.documentId!==second.documentId||first.href!==second.href||first.documentId===pin.documentId||!marriottPublicPriceUrlsEquivalent(expectedHref,first.href))throw new Failure('document-replaced');
  pin=second;result.documentReplacements=1;
 };
 const guard=async():Promise<string>=>{
  const tab=await read(()=>api.tabs.get(id!),2000);if(tab.active===true)throw new Failure('focus-or-activation');if(tab.pendingUrl||typeof tab.url!=='string'||!marriottPublicPriceUrlsEquivalent(expectedHref,tab.url)||!marriottPublicPriceUrlsEquivalent(pin.href,tab.url))throw new Failure('url-changed');
  const currentHref=tab.url,rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottLifecycleGuard,args:[currentHref]}),2500);
  if(rows.length!==1||rows[0]?.documentId!==pin.documentId||rows[0].result!==true)throw new Failure('document-replaced');
  return currentHref;
 };
 const captureOnce=async(phase:MarriottT1LifecyclePhase):Promise<MarriottT1LifecycleSample>=>{
  const currentHref=await guard(),captureEnd=deadline-8000;if(captureEnd-Date.now()<6000)throw new Failure('insufficient-reserve');
  let pageRows,priceRows;
  try{
   pageRows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottLifecyclePage,args:[currentHref]}),4000,captureEnd);
   priceRows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottPublicPricePage as (...args:any[])=>MarriottPublicPricePage,args:[currentHref,request.query,request.query.destination,1,'snapshot',true]}),8000,captureEnd);
  }catch(error){if(error instanceof HotelFlowError)throw error;throw new Failure('document-replaced');}
  const page=pageRows.length===1?pageRows[0]:undefined,price=priceRows.length===1?priceRows[0]:undefined;
  if(page?.documentId!==pin.documentId||price?.documentId!==pin.documentId)throw new Failure('document-replaced');
  if(!validMarriottLifecyclePage(page.result)||page.result.state!=='ready'||!validMarriottPublicPricePage(price.result))throw new Failure('invalid-response');
  if(page.result.focused)throw new Failure('focus-or-activation');
  if(['access-denied','challenge','rate-limited'].includes(price.result.status))throw new Failure('refusal');
  const p=price.result,projection:MarriottPriceProjection={status:p.status,ratesParsed:p.ratesParsed,candidateCount:p.candidateCount,propertyCount:p.propertyCount,destinationProof:p.destinationProof,readiness:p.readiness,initialResponseStatus:p.initialResponseStatus??null};
  if(!validMarriottPriceProjection(projection))throw new Failure('invalid-response');await guard();
  return {phase,elapsedMs:elapsed(),tabActive:false,page:page.result,price:projection};
 };
 const capture=async(phase:MarriottT1LifecyclePhase):Promise<MarriottT1LifecycleSample>=>{try{return await captureOnce(phase);}catch(error){if(!(error instanceof Failure)||error.outcome!=='document-replaced')throw error;await repin();return captureOnce(phase);}};
 try{
  owner=new HotelTabs(api,controller.signal,'marriott');await read(()=>owner!.initialize(),6000);
  result.stage='open';id=await read(()=>owner!.openMarriottResults(request.query),6000);
  result.stage='settle';pin=await read(()=>settleMarriottDirectResult(owner!,id!,request.query,deadline-8000,controller.signal),9000,deadline-8000);if(!marriottPublicPriceUrlsEquivalent(expectedHref,pin.href))throw new Failure('context-changed');await guard();
  const settledAt=Date.now(),schedule:[MarriottT1LifecyclePhase,number][]=[['plus-30s',30000],['plus-60s',60000],['plus-90s',90000],['plus-120s',120000]];
  for(const [phase,offset] of schedule){await pause(settledAt+offset-Date.now());result.stage='sample';result.samples.push(await capture(phase));}
  result.outcome='observed';
 }catch(error){
  result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof Failure?error.outcome:error instanceof HotelFlowError?(error.reason==='site-changed'?'context-changed':['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as MarriottT1LifecycleOutcome:'network-error'):'network-error';
 }finally{
  clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;
 }
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';result.samples=[];}else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';result.samples=[];}else if(result.outcome==='observed')result.stage='complete';
 result.elapsedMs=elapsed();return result;
}
