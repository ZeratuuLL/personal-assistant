import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi} from './tabs.js';
import {hyattPublicResultsUrl} from './hyatt-public-query.js';
import {hyattNativeResultDocument} from './hyatt-native-result-document.js';
import {flightPropsPage} from './hyatt-initial-data-page.js';
import {validFlightPropsPage} from './hyatt-initial-data-protocol.js';
import {normalizeHyattInitialPrices} from './hyatt-initial-price.js';
import {emptyHyattPublicPrices,validHyattPublicPriceRequest,hyattPublicPricesMatch,hyattInitialCaptureStatus,type HyattPublicPriceRequest,type HyattInitialPriceResult,type HyattPublicPriceDiagnostic,type HyattPublicReadDiagnostic,type HyattInitialCaptureDiagnostic} from './hyatt-public-price-protocol.js';
import type {HyattSettlingState} from './hyatt-native-search-protocol.js';

export async function performHyattInitialPriceSearch(request:HyattPublicPriceRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HyattInitialPriceResult;cleanupComplete:boolean}> {
 if(!validHyattPublicPriceRequest(request)||request.tabId!==undefined)throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+60000,fixed=hyattPublicResultsUrl(request.query)!,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,60000);
 let owner:HotelTabs|undefined,id:number|undefined,stage:HyattPublicPriceDiagnostic['stage']='initialize',reason:HyattPublicPriceDiagnostic['reason']='read-failed',stageStarted=started;
 let settlingState:HyattSettlingState|null=null;
 type Observation=Omit<HyattPublicReadDiagnostic,'elapsedMs'>&{started:number};let currentRead:Observation|null=null;
 let initialCapture:HyattInitialCaptureDiagnostic|undefined;
 const enter=(next:typeof stage)=>{stage=next;stageStarted=Date.now();currentRead=null;initialCapture=undefined;};
 const diagnostic=():HyattPublicPriceDiagnostic=>{const now=Date.now(),elapsedMs=Math.min(60000,Math.max(0,now-started));return {stage,reason,elapsedMs,stageElapsedMs:Math.min(elapsedMs,Math.max(0,now-stageStarted)),settlingState:stage==='result-settle'?settlingState:null,read:currentRead?{operation:currentRead.operation,settlement:currentRead.settlement,elapsedMs:Math.min(60000,Math.max(0,now-currentRead.started)),budgetMs:currentRead.budgetMs}:null,...(stage==='price-read'&&['page-invalid','refusal'].includes(reason)&&initialCapture?{initialCapture:structuredClone(initialCapture)}:{})};};
 function rejectCapture(evidence:HyattInitialCaptureDiagnostic):never {initialCapture=evidence;reason=hyattInitialCaptureStatus(evidence)==='site-changed'?'page-invalid':'refusal';throw new HotelFlowError('site-changed');}
 const empty=(status:HyattInitialPriceResult['status']):HyattInitialPriceResult=>({...emptyHyattPublicPrices(request,status),inspection:'owned-tab',page:null,operations:{currency:null,guests:null},bindingEvidence:null,initialData:null,diagnostic:status==='ready'?null:diagnostic()});
 let result=empty('site-changed'),cleanupComplete=false;
 const check=(end=deadline)=>{if(signal.aborted)throw new HotelFlowError('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new HotelFlowError('timeout');};
 const read=async<T>(name:HyattPublicReadDiagnostic['operation'],operation:()=>Promise<T>,limit:number,end=deadline,floor=1):Promise<T>=>{
  currentRead=null;check(end);const now=Date.now(),budgetMs=Math.min(limit,end-now,deadline-now);if(budgetMs<floor)throw new HotelFlowError('timeout');
  const observation:Observation={operation:name,settlement:'pending',started:now,budgetMs};currentRead=observation;
  let pending:Promise<T>;try{pending=operation();}catch(error){observation.settlement='rejected';throw error;}
  void pending.then(()=>{observation.settlement='resolved';},()=>{observation.settlement='rejected';});
  const value=await hotelBounded(pending,budgetMs,controller.signal);check(end);return value;
 };
 type Pin={href:string;documentId:string};
 const tab=async(end=deadline)=>{let current;try{current=await read('result-tab',()=>api.tabs.get(id!),2000,end);}catch(error){if(stage==='result-settle'&&!(error instanceof HotelFlowError&&['timeout','cancelled'].includes(error.reason)))settlingState='tab-unavailable';throw error;}if(!current||current.id!==id){if(stage==='result-settle')settlingState='tab-unavailable';throw new HotelFlowError('site-changed');}return current;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  reason='document-changed';const before=await tab(end);if(before.pendingUrl||typeof before.url!=='string'||before.url===''||before.url==='about:blank'){if(original)throw new HotelFlowError('site-changed');if(stage==='result-settle')settlingState='pending-navigation';return null;}
  if(before.url!==fixed||original&&before.url!==original.href)throw new HotelFlowError('site-changed');const href=before.url;
  const rows=await read('result-document',()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[href]}),2500,end);
  const row=rows.length===1?rows[0]:undefined;if(!row?.documentId||!['ready','loading','untrusted'].includes(String(row.result))||original&&row.documentId!==original.documentId)throw new HotelFlowError('site-changed');
  const after=await tab(end);if(after.pendingUrl||after.url!==href||row.result!=='ready'){if(original)throw new HotelFlowError('site-changed');if(stage==='result-settle')settlingState=row.result==='loading'?'document-loading':'awaiting-stability';return null;}return {href,documentId:row.documentId};
 };
 try{
  owner=new HotelTabs(api,controller.signal,'hyatt');await read('initialize',()=>owner!.initialize(),6000);
  enter('navigation');id=await read('navigation',()=>owner!.openHyattResults(request.query),8000);
  enter('result-settle');settlingState=null;
  // Inactive Chrome tabs may throttle a nominal 250 ms service-worker timer by
  // tens of seconds. Keep ten seconds for the bounded capture and validation, and
  // inspect again after a delayed wake instead of treating the local poll cadence
  // as the result deadline. A ready pin is accepted only after an immediate
  // same-document confirmation on the exact constructed URL.
  const settleEnd=deadline-10000;let original:Pin|null=null;
  while(Date.now()<settleEnd){
   const found=await pin(undefined,settleEnd);
   if(found){
    settlingState='awaiting-stability';const confirmed=await pin(undefined,settleEnd);
    if(confirmed&&confirmed.href===found.href&&confirmed.documentId===found.documentId){original=confirmed;break;}
   }
   if(Date.now()>=settleEnd)break;
   await read('pause',()=>hotelPause(Math.min(250,Math.max(1,settleEnd-Date.now())),controller.signal),settleEnd-Date.now(),settleEnd);
  }
  if(!original)throw new HotelFlowError('timeout');
  enter('price-read');await pin(original);reason='page-invalid';
  const rows=await read('price-page',()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original!.documentId]},injectImmediately:true,world:'ISOLATED',func:flightPropsPage,args:[original!.href]}),8000,deadline-2000,4000);
  if(!Array.isArray(rows))rejectCapture({outcome:'rows-invalid'});
  if(rows.length===0)rejectCapture({outcome:'rows-empty'});
  if(rows.length!==1)rejectCapture({outcome:'rows-multiple'});
  const row=rows[0];
  if(typeof row?.documentId!=='string'||row.documentId.length===0)rejectCapture({outcome:'document-missing'});
  if(row!.documentId!==original.documentId)rejectCapture({outcome:'document-mismatch'});
  const capture=row!.result;
  if(!validFlightPropsPage(capture))rejectCapture({outcome:'schema-invalid'});
  if(capture.status!=='captured')rejectCapture({outcome:'reader-rejected',state:capture.state,status:capture.status,counters:{...capture.counters},...(capture.publicPage?{publicPage:{...capture.publicPage}}:{})});
  if(capture.state!=='ready')rejectCapture({outcome:'schema-invalid'});
  await pin(original);enter('result-validation');reason='page-invalid';
  const initialData=normalizeHyattInitialPrices(capture,request,Date.now());check();reason=initialData.status==='query-unverified'?'query-proof':initialData.status==='pricing-unavailable'?'price-proof':'page-invalid';
  result={...empty(initialData.status),initialData};if(!hyattPublicPricesMatch(result,request))throw new HotelFlowError('site-changed');
 }catch(error){const status=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof HotelFlowError?(initialCapture?hyattInitialCaptureStatus(initialCapture):error.reason):'network-error';reason=status==='cancelled'?'aborted':status==='timeout'?'deadline':error instanceof HotelFlowError?reason:'read-failed';result=empty(['permission-required','browser-required','cancelled','timeout','network-error','access-denied','challenge','rate-limited'].includes(status)?status as HyattInitialPriceResult['status']:'site-changed');}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();cleanupComplete=owner?await owner.close(10000):true;}
 if(!cleanupComplete){enter('cleanup');reason='cleanup';result=empty('cleanup-failed');}else if(signal.aborted){enter('cleanup');reason='aborted';result=empty('cancelled');}
 return {result,cleanupComplete};
}
