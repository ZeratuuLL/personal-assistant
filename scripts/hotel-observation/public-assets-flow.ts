import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {hyattPublicQueryUrl,validHyattPublicQuery,type HyattPublicQuery} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import {publicAssetsPage} from './public-assets-page.js';
import {validPublicAssetsPage,type PublicAssetsPageResult} from './public-assets-protocol.js';
export interface PublicAssetsRequest {source:'hyatt';profile:string;query:HyattPublicQuery;nonce:string}
export type PublicAssetsOutcome='cataloged'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type PublicAssetsStage='initialize'|'navigation'|'settle'|'catalog'|'cleanup'|'complete';
export interface PublicAssetsResult {kind:'hotel-public-assets-v1';source:'hyatt';profile:string;outcome:PublicAssetsOutcome;stage:PublicAssetsStage;elapsedMs:number;catalog:PublicAssetsPageResult|null;cleanupComplete:boolean}
const outcomes:PublicAssetsOutcome[]=['cataloged','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:PublicAssetsStage[]=['initialize','navigation','settle','catalog','cleanup','complete'];
export function validPublicAssetsRequest(value:unknown):value is PublicAssetsRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validHyattPublicQuery(value.query)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validPublicAssetsResult(value:unknown,request:{source:'hyatt';profile:string}):value is PublicAssetsResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','catalog','cleanupComplete'])||value.kind!=='hotel-public-assets-v1'||value.source!==request.source||value.source!=='hyatt'||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!outcomes.includes(value.outcome as PublicAssetsOutcome)||!stages.includes(value.stage as PublicAssetsStage)||!Number.isInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>60000||typeof value.cleanupComplete!=='boolean')return false;
 if(value.catalog!==null&&(!validPublicAssetsPage(value.catalog)||value.catalog.state!=='ready'))return false;
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 if(value.outcome==='cataloged'?!(value.cleanupComplete&&value.stage==='complete'&&value.catalog!==null):value.stage==='complete')return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=32768;
}

class AssetFailure extends Error {constructor(readonly outcome:PublicAssetsOutcome){super(outcome);}}
export async function performPublicAssets(request:PublicAssetsRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<PublicAssetsResult> {
 if(!validPublicAssetsRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+45000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,45000);
 const result:PublicAssetsResult={kind:'hotel-public-assets-v1',source:'hyatt',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,catalog:null,cleanupComplete:false};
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
  result.stage='catalog';await pin(original);
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original!.documentId]},injectImmediately:true,world:'ISOLATED',func:publicAssetsPage,args:[original!.href]}),2500);
  const row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==original.documentId)throw new AssetFailure('context-changed');
  if(!validPublicAssetsPage(row.result))throw new AssetFailure('invalid-response');
  if(row.result.state!=='ready')throw new AssetFailure('context-changed');
  await pin(original);result.catalog=row.result;result.outcome='cataloged';
 }catch(error){result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof AssetFailure?error.outcome:error instanceof HotelFlowError?(['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as PublicAssetsOutcome:'network-error'):'network-error';}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';}else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';}else if(result.outcome==='cataloged')result.stage='complete';
 result.elapsedMs=elapsed();return result;
}
