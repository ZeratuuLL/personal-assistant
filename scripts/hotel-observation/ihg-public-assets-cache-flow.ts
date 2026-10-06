import {HotelFlowError,HotelTabs,hotelBounded,hotelPause,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {ihgAccountDocument,ihgHomeURL} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';
import {hotelAccountProof} from '../../packages/browser-extension/src/hotel/proof.js';
import {hotelStaticCachePage} from '../../packages/browser-extension/src/hotel/static-cache-page.js';
import {ihgPublicAssetsCatalogPage} from './ihg-public-assets-cache-page.js';
import {validIhgPublicAssetCatalog,validIhgPublicAssetFiles,validIhgPublicAssetsCacheRequest,type IhgPublicAssetsCacheOutcome,type IhgPublicAssetsCacheRequest,type IhgPublicAssetsCacheResult} from './ihg-public-assets-cache-protocol.js';

class Stop extends Error {constructor(readonly outcome:IhgPublicAssetsCacheOutcome){super(outcome);}}
type Pin={tabId:number;documentId:string;href:string};

export async function performIhgPublicAssetsCache(request:IhgPublicAssetsCacheRequest,api:HotelBrowserApi,outer:AbortSignal):Promise<IhgPublicAssetsCacheResult> {
 if(!validIhgPublicAssetsCacheRequest(request))throw Error('invalid-ihg-public-assets-cache-request');
 const started=Date.now(),controller=new AbortController(),abort=()=>controller.abort(),timer=setTimeout(()=>controller.abort(),55000);outer.addEventListener('abort',abort,{once:true});if(outer.aborted)abort();
 const result:IhgPublicAssetsCacheResult={kind:'hotel-ihg-public-assets-cache-v1',source:'ihg',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,accountState:null,catalog:null,files:[],cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined,timedOut=false;
 const read=async<T>(promise:Promise<T>,ms:number)=>hotelBounded(promise,ms,controller.signal);
 const pin=async(expected?:Pin):Promise<Pin|null>=>{
  const tab=await read(api.tabs.get(id!),2000);if(tab.active!==false||tab.pendingUrl||!tab.url||tab.url==='about:blank')return null;let parsed:URL;try{parsed=new URL(tab.url);}catch{return null;}if(tab.url!==ihgHomeURL||parsed.origin!=='https://www.ihg.com'||parsed.username||parsed.password||expected&&tab.url!==expected.href)return null;
  const rows=await read(api.scripting.executeScript({target:{tabId:id!,...(expected?{documentIds:[expected.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:ihgAccountDocument,args:[tab.url]}),2500),row=rows.length===1?rows[0]:undefined;
  if(!row?.documentId||row.result!=='ready'||expected&&row.documentId!==expected.documentId)return null;const after=await read(api.tabs.get(id!),2000);return after.active===false&&!after.pendingUrl&&after.url===tab.url?{tabId:id!,documentId:row.documentId,href:tab.url}:null;
 };
 try{
  owner=new HotelTabs(api,controller.signal,'ihg');await read(owner.initialize(),6000);id=await read(owner.open('home'),8000);result.stage='account';
  const accountEnd=Date.now()+20000;while(Date.now()<accountEnd){const inspection=await owner.inspect(id);if(inspection.state==='authenticated'){const proof=await hotelAccountProof(request.expected.salt,inspection.identity);if(proof.identityDigest!==request.expected.identityDigest)throw new Stop('identity-mismatch');result.accountState='authenticated';break;}if(inspection.state==='signed-out'){result.accountState='signed-out';break;}if(inspection.state!=='pending')throw new Stop(inspection.state==='network-error'?'network-error':'context-changed');await hotelPause(300,controller.signal);}if(!result.accountState)throw new Stop('timeout');
  result.stage='settle';const settleEnd=Date.now()+10000;let fixed:Pin|null=null,previous:Pin|null=null;while(Date.now()<settleEnd){const found=await pin();if(found&&previous&&found.documentId===previous.documentId&&found.href===previous.href){fixed=found;break;}previous=found;await hotelPause(250,controller.signal);}if(!fixed)throw new Stop('timeout');
  result.stage='catalog';const catalogRows=await read(api.scripting.executeScript({target:{tabId:id,documentIds:[fixed.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgPublicAssetsCatalogPage,args:[fixed.href]}),5000),catalogRow=catalogRows.length===1?catalogRows[0]:undefined;
  if(catalogRow?.documentId!==fixed.documentId||catalogRow.result?.state!=='ready'||!validIhgPublicAssetCatalog(catalogRow.result.catalog)||!await pin(fixed))throw new Stop('context-changed');const catalog=catalogRow.result.catalog;
  result.stage='cache';const urls=catalog.entries.map(entry=>entry.url),budget=18000;const cacheRows=await read(api.scripting.executeScript({target:{tabId:id,documentIds:[fixed.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelStaticCachePage,args:[urls,'https://www.ihg.com',budget]}),budget+1000),cacheRow=cacheRows.length===1?cacheRows[0]:undefined;
  if(cacheRow?.documentId!==fixed.documentId||cacheRow.result?.state!=='ready'||!Array.isArray(cacheRow.result.files)||!await pin(fixed))throw new Stop(cacheRow?.result?.state==='timeout'?'timeout':'context-changed');const files=[...cacheRow.result.files],large=files.map((file,index)=>file?.status==='too-large'?index:-1).filter(index=>index>=0);
  if(large.length===1){const index=large[0]!,entry=catalog.entries[index]!,size=entry.decodedBodySize??entry.encodedBodySize,cachedTotal=files.reduce((sum,file)=>sum+(file?.status==='cached'?file.bytes:0),0),remaining=4*1024*1024-cachedTotal;if(size!==null&&size>0&&size<=remaining){const largeBudget=20000,rows=await read(api.scripting.executeScript({target:{tabId:id,documentIds:[fixed.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelStaticCachePage,args:[[entry.url],'https://www.ihg.com',largeBudget,{fileLimit:8*1024*1024,totalLimit:8*1024*1024,fileTimeoutMs:20000}]}),largeBudget+1000),row=rows.length===1?rows[0]:undefined;if(row?.documentId!==fixed.documentId||row.result?.state!=='ready'||!Array.isArray(row.result.files)||row.result.files.length!==1||!await pin(fixed))throw new Stop(row?.result?.state==='timeout'?'timeout':'context-changed');const candidate=row.result.files[0];if(candidate?.status!=='cached'||candidate.bytes<=remaining)files[index]=candidate;}}
  if(!validIhgPublicAssetFiles(files,catalog))throw new Stop('invalid-response');result.catalog=catalog;result.files=files;result.outcome='captured';
 }catch(error){timedOut=!outer.aborted&&controller.signal.aborted;result.outcome=outer.aborted?'cancelled':timedOut?'timeout':error instanceof Stop?error.outcome:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as IhgPublicAssetsCacheOutcome:'network-error';}
 finally{clearTimeout(timer);outer.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';result.accountState=null;result.catalog=null;result.files=[];}else if(result.outcome==='captured')result.stage='complete';else{result.accountState=null;result.catalog=null;result.files=[];}
 result.elapsedMs=Math.min(60000,Math.max(0,Math.round(Date.now()-started)));return result;
}
