import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {hyattPublicResultsUrl} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import {hotelStaticCachePage} from '../../packages/browser-extension/src/hotel/static-cache-page.js';
import {hyattRoomSourceUrl,hyattRoomSourceUrls,hyattRoomSourceLimits,validHyattRoomSourcePage,validHyattRoomSourceRequest,type HyattRoomSourceRequest,type HyattRoomSourceResult,type HyattRoomSourceOutcome} from './hyatt-room-source-protocol.js';
class SurfaceFailure extends Error {constructor(readonly outcome:HyattRoomSourceOutcome){super(outcome);}}
export async function performHyattRoomSource(request:HyattRoomSourceRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<HyattRoomSourceResult> {
 if(!validHyattRoomSourceRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+60000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,60000);
 const result:HyattRoomSourceResult={kind:'hyatt-room-source-v1',source:'hyatt',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,propertyVerification:'unverified',queryVerification:'unverified',priceVerification:'unverified',childOccupancyVerification:'unverified',files:[],cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined,navigated=false;
 const check=(end=deadline)=>{if(signal.aborted)throw new SurfaceFailure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new SurfaceFailure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,budget:number,end=deadline):Promise<T>=>{check(end);const operationEnd=Math.min(end,deadline,Date.now()+budget),limit=operationEnd-Date.now();if(limit<=0)throw new SurfaceFailure('timeout');const value=await hotelBounded(operation(),limit,controller.signal);check(operationEnd);return value;};
 const pause=async(end:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{await read(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,Math.min(250,Math.max(1,end-Date.now())));}),end-Date.now(),end);}finally{clearTimeout(timer);}};
 type Pin={href:string;documentId:string};
 const tab=async(end:number)=>{const value=await read(()=>api.tabs.get(id!),2000,end);if(!value||value.id!==id)throw new SurfaceFailure('context-changed');return value;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  const before=await tab(end);if(before.pendingUrl||!before.url||before.url==='about:blank'){if(original)throw new SurfaceFailure('context-changed');return null;}
  if(before.url!==hyattRoomSourceUrl||original&&before.url!==original.href)throw new SurfaceFailure('context-changed');
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[hyattRoomSourceUrl]}),2500,end);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
  if(typeof row?.documentId!=='string'||!row.documentId||!['ready','loading'].includes(String(row.result))||original&&row.documentId!==original.documentId)throw new SurfaceFailure('context-changed');
  const after=await tab(end);if(after.pendingUrl||after.url!==before.url||row.result!=='ready'){if(original)throw new SurfaceFailure('context-changed');return null;}
  return {href:hyattRoomSourceUrl,documentId:row.documentId};
 };
 try{
  // Reuse HotelTabs' unchanged blank ownership/pending-creation lifecycle. Its
  // one generated, fixed search update is translated before reaching Chrome;
  // this adapter permits no other update and never visits the search route.
  const tabs:HotelBrowserApi['tabs']={onCreated:api.tabs.onCreated,create:options=>api.tabs.create(options),query:options=>api.tabs.query(options),get:tabId=>api.tabs.get(tabId),remove:tabId=>api.tabs.remove(tabId),update:(tabId,options)=>{
   check();if(navigated||Object.keys(options).length!==1||options.url!==hyattPublicResultsUrl(request.query))throw new SurfaceFailure('context-changed');
   navigated=true;return api.tabs.update(tabId,{url:hyattRoomSourceUrl});
  }};
  owner=new HotelTabs({permissions:api.permissions,windows:api.windows,tabs,scripting:api.scripting,runtime:api.runtime},controller.signal,'hyatt');
  await read(()=>owner!.initialize(),6000);result.stage='navigation';id=await read(()=>owner!.openHyattResults(request.query),8000);
  result.stage='settle';const settleEnd=Math.min(deadline,Date.now()+12000);let previous:Pin|null=null,original:Pin|null=null;
  while(Date.now()<settleEnd){const found=await pin(undefined,settleEnd);if(found&&previous&&found.href===previous.href&&found.documentId===previous.documentId){original=found;break;}previous=found;await pause(settleEnd);}
  if(!original)throw new SurfaceFailure('timeout');
  result.stage='cache';await pin(original);
  const cacheBudget=Math.min(25000,deadline-Date.now()-2000);if(cacheBudget<20000)throw new SurfaceFailure('timeout');
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original!.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelStaticCachePage,args:[hyattRoomSourceUrls,'https://www.hyatt.com',cacheBudget,hyattRoomSourceLimits]}),cacheBudget+1000);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
  if(row?.documentId!==original.documentId)throw new SurfaceFailure('context-changed');
  if(!validHyattRoomSourcePage(row.result))throw new SurfaceFailure('invalid-response');
  if(row.result.state!=='ready')throw new SurfaceFailure(row.result.state==='timeout'?'timeout':'context-changed');
  await pin(original);check();result.files=row.result.files;result.outcome=row.result.files[0]!.status==='cached'?'captured':row.result.files[0]!.status;
 }catch(error){result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof SurfaceFailure?error.outcome:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as HyattRoomSourceOutcome:'network-error';}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';}else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';}else if(['captured','unavailable','rejected','too-large'].includes(result.outcome))result.stage='complete';
 if(!['captured','unavailable','rejected','too-large'].includes(result.outcome))result.files=[];
 result.elapsedMs=Math.min(70000,Math.max(0,Math.round(Date.now()-started)));return result;
}

