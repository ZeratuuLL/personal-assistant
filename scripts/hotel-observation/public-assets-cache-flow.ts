import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {hyattPublicQueryUrl,validHyattPublicQuery,type HyattPublicQuery} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import {hotelStaticCachePage} from '../../packages/browser-extension/src/hotel/static-cache-page.js';
import type {HotelStaticCacheFile} from '../../packages/browser-extension/src/hotel/static-cache-protocol.js';
import {validPublicAssetUrl} from './public-assets-protocol.js';
import {publicAssetsCacheUrls,validPublicAssetsCacheFiles,validPublicAssetsCachePage} from './public-assets-cache-protocol.js';
export interface PublicAssetsCacheRequest {source:'hyatt';profile:string;query:HyattPublicQuery;nonce:string}
export type PublicAssetsCacheOutcome='captured'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type PublicAssetsCacheStage='initialize'|'navigation'|'settle'|'cache'|'cleanup'|'complete';
export interface PublicAssetsCacheResult {kind:'hotel-public-assets-cache-v1';source:'hyatt';profile:string;outcome:PublicAssetsCacheOutcome;stage:PublicAssetsCacheStage;elapsedMs:number;files:HotelStaticCacheFile[];cleanupComplete:boolean}
const outcomes:PublicAssetsCacheOutcome[]=['captured','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:PublicAssetsCacheStage[]=['initialize','navigation','settle','cache','cleanup','complete'];
export function validPublicAssetsCacheRequest(value:unknown):value is PublicAssetsCacheRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validHyattPublicQuery(value.query)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validPublicAssetsCacheResult(value:unknown,request:{source:'hyatt';profile:string}):value is PublicAssetsCacheResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','files','cleanupComplete'])||value.kind!=='hotel-public-assets-cache-v1'||value.source!==request.source||value.source!=='hyatt'||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!outcomes.includes(value.outcome as PublicAssetsCacheOutcome)||!stages.includes(value.stage as PublicAssetsCacheStage)||!Number.isInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>60000||typeof value.cleanupComplete!=='boolean')return false;
 if(!Array.isArray(value.files)||value.files.length!==0&&!validPublicAssetsCacheFiles(value.files))return false;
 if(!['captured','cleanup-failed'].includes(String(value.outcome))&&value.files.length!==0)return false;
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 if(value.outcome==='captured'?!(value.cleanupComplete&&value.stage==='complete'&&validPublicAssetsCacheFiles(value.files)):value.stage==='complete')return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=6*1024*1024-512;
}

class AssetFailure extends Error {constructor(readonly outcome:PublicAssetsCacheOutcome){super(outcome);}}
export async function performPublicAssetsCache(request:PublicAssetsCacheRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<PublicAssetsCacheResult> {
 if(!validPublicAssetsCacheRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+45000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,45000);
 const result:PublicAssetsCacheResult={kind:'hotel-public-assets-cache-v1',source:'hyatt',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,files:[],cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined;
 const elapsed=()=>Math.min(60000,Math.max(0,Math.round(Date.now()-started)));
 const check=(end=deadline)=>{if(signal.aborted)throw new AssetFailure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new AssetFailure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,budget:number,end=deadline):Promise<T>=>{check(end);const budgetMs=Math.min(budget,end-Date.now(),deadline-Date.now());if(budgetMs<=0)throw new AssetFailure('timeout');const value=await hotelBounded(operation(),budgetMs,controller.signal);check(end);return value;};
 const pause=async(delay:number,end=deadline)=>{check(end);let timer:ReturnType<typeof setTimeout>|undefined;try{await read(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,delay);}),end-Date.now(),end);}finally{clearTimeout(timer);}};
 type Pin={href:string;documentId:string};
 const tab=async(end=deadline)=>{const current=await read(()=>api.tabs.get(id!),2000,end);if(!current||current.id!==id)throw new AssetFailure('context-changed');return current;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  const before=await tab(end);if(before.pendingUrl||typeof before.url!=='string'||before.url===''||before.url==='about:blank'){if(original)throw new AssetFailure('context-changed');return null;}
  if(!hyattPublicQueryUrl(before.url,request.query)||original&&before.url!==original.href)throw new AssetFailure('context-changed');const href=before.url!;
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[href]}),2500,end);
  const row=rows.length===1?rows[0]:undefined;if(!row?.documentId||!['ready','loading','untrusted'].includes(String(row.result))||original&&row.documentId!==original.documentId)throw new AssetFailure('context-changed');
  const after=await tab(end);if(after.pendingUrl||after.url!==href||row.result!=='ready'){if(original)throw new AssetFailure('context-changed');return null;}
  return {href,documentId:row.documentId};
 };
 try{
  owner=new HotelTabs(api,controller.signal,'hyatt');await read(()=>owner!.initialize(),6000);
  result.stage='navigation';id=await read(()=>owner!.openHyattResults(request.query),8000);
  result.stage='settle';const settleEnd=Math.min(deadline,Date.now()+12000);let previous:Pin|null=null,original:Pin|null=null;
  while(Date.now()<settleEnd){const found=await pin(undefined,settleEnd);if(found&&previous&&found.href===previous.href&&found.documentId===previous.documentId){original=found;break;}previous=found;await pause(Math.min(250,Math.max(1,settleEnd-Date.now())),settleEnd);}
  if(!original)throw new AssetFailure('timeout');
  result.stage='cache';await pin(original);
  if(!publicAssetsCacheUrls.every(validPublicAssetUrl))throw new AssetFailure('invalid-response');
  const cacheBudget=Math.min(25000,deadline-Date.now()-2000);
  if(cacheBudget<10000)throw new AssetFailure('timeout');
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original!.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelStaticCachePage,args:[publicAssetsCacheUrls,'https://www.hyatt.com',cacheBudget]}),cacheBudget+1000);
  const row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==original.documentId)throw new AssetFailure('context-changed');
  if(!validPublicAssetsCachePage(row.result))throw new AssetFailure('invalid-response');
  if(row.result.state!=='ready')throw new AssetFailure(row.result.state==='timeout'?'timeout':'context-changed');
  await pin(original);result.files=row.result.files;result.outcome='captured';
 }catch(error){result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof AssetFailure?error.outcome:error instanceof HotelFlowError?(['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as PublicAssetsCacheOutcome:'network-error'):'network-error';}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';}else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';result.files=[];}else if(result.outcome==='captured')result.stage='complete';
 result.elapsedMs=elapsed();return result;
}
