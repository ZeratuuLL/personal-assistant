import {emptyDiscovery} from './discovery-flow.js';
import {hotelDiscoveryPage} from './discovery-page.js';
import {discoveryEntries,discoveryBytes,discoveryLimit,discoveryMatchesRequest,validDiscoveryRequest,validHotelEntryPageResult,type HotelDiscoveryRequest,type HotelDiscoveryResult,type HotelDiscoveryPhase} from './discovery-protocol.js';
import {hotelBounded,hotelEntryDocument,HotelFlowError,type HotelBrowserApi,type HotelTab} from './tabs.js';

// This reader does not construct a tab owner. Only the supplied tab and its
// original top-level document may be read; no lifecycle listeners are needed.
export async function performHotelExistingEntry(request:HotelDiscoveryRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HotelDiscoveryResult;cleanupComplete:boolean}> {
 if(!validDiscoveryRequest(request)||request.step!=='existing-entry')throw new HotelFlowError('site-changed');
 const id=request.tabId!,deadline=Date.now()+15000,origin=new URL(discoveryEntries[request.source]).origin;
 let phase:HotelDiscoveryPhase='initialization',result=emptyDiscovery(request,'site-changed');
 const check=()=>{if(signal.aborted)throw new HotelFlowError('cancelled');if(Date.now()>=deadline)throw new HotelFlowError('timeout');};
 const read=async<T>(operation:()=>Promise<T>,limit:number):Promise<T>=>{
  check();const value=await hotelBounded(operation(),Math.min(limit,deadline-Date.now()),signal);check();return value;
 };
 const settledHref=(tab:HotelTab):string=>{
  if(!tab||tab.id!==id||tab.pendingUrl||tab.status==='loading'||typeof tab.url!=='string')throw new HotelFlowError('site-changed');
  let url:URL;try{url=new URL(tab.url);}catch{throw new HotelFlowError('site-changed');}
  if(url.origin!==origin||url.username||url.password)throw new HotelFlowError('site-changed');
  return tab.url;
 };
 try{
  if(!await read(()=>api.permissions.contains({permissions:['scripting'],origins:[origin+'/*']}),2000))throw new HotelFlowError('permission-required');
  phase='entry-document';
  const href=settledHref(await read(()=>api.tabs.get(id),2000));
  const pins=await read(()=>api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:[request.source]}),2500);
  const pin=Array.isArray(pins)&&pins.length===1?pins[0]:undefined;
  if(typeof pin?.documentId!=='string'||!pin.documentId||pin.result!=='ready')throw new HotelFlowError('site-changed');
  if(settledHref(await read(()=>api.tabs.get(id),2000))!==href)throw new HotelFlowError('site-changed');
  phase='inspection';
  const samples=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId!]},injectImmediately:true,world:'ISOLATED',func:hotelDiscoveryPage,args:[request.source]}),4000);
  const sample=Array.isArray(samples)&&samples.length===1?samples[0]:undefined;
  if(sample?.documentId!==pin.documentId||!validHotelEntryPageResult(sample.result,request.source)||discoveryBytes(sample.result.evidence)>23*1024)throw new HotelFlowError('site-changed');
  // A same-href reload is also a document change. Never substitute or repin it.
  const final=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId!]},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:[request.source]}),2500);
  if(!Array.isArray(final)||final.length!==1||final[0]?.documentId!==pin.documentId||final[0].result!=='ready')throw new HotelFlowError('site-changed');
  if(settledHref(await read(()=>api.tabs.get(id),2000))!==href)throw new HotelFlowError('site-changed');
  if(sample.result.state==='ready'){
   const evidence=sample.result.evidence!,useful=evidence.controls.length+evidence.links.length+evidence.scripts.length>0;
   result={...emptyDiscovery(request,useful?'ready':'entry-unrecognized',useful?'completed':'inspection'),evidence:useful||evidence.layout?evidence:null};
  }else result=emptyDiscovery(request,sample.result.state==='pending'?'site-changed':sample.result.state,phase);
  check();
  if(discoveryBytes(result)>discoveryLimit||!discoveryMatchesRequest(result,request))throw new HotelFlowError('site-changed');
 }catch(error){result=emptyDiscovery(request,signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof HotelFlowError?error.reason:'network-error',phase);}
 return {result,cleanupComplete:true};
}
