import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi,type HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
import {ihgAccountDocument} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';
import {hotelAccountProof} from '../../packages/browser-extension/src/hotel/proof.js';
import {ihgDirectResultsUrl} from '../../packages/browser-extension/src/hotel/ihg-direct-results-query.js';
import {ihgSearchPage,validIhgSearchFormResult,type IhgSearchFormAction,type IhgSearchFormResult} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {ihgRequestContractObserver,ihgRequestContractScope} from '../../packages/browser-extension/src/hotel/ihg-request-contract-observer.js';
import {armIhgNativeTwoRoomLanding,armIhgRequestContractCapture,ihgNativeTwoRoomLandingClasses,registerIhgRequestContractCapture,unregisterIhgRequestContractCapture,type IhgRequestContractCaptureApi,type IhgRequestContractLease} from '../../packages/browser-extension/src/hotel/ihg-request-contract-capture.js';
import {validIhgNativeOffersScope,validIhgRequestContractSnapshot,type IhgNativeOffersScope,type IhgRequestContractRequest,type IhgRequestContractSnapshot} from '../../packages/browser-extension/src/hotel/ihg-request-contract-protocol.js';
import type {IhgRequestContractFlowApi,IhgRequestContractPin,IhgRequestContractPreparationUpdate,IhgRequestContractFormRecord,IhgNativeLandingClasses} from './ihg-request-contract-flow.js';
import {ihgNativeRoomAnchor} from './ihg-native-two-room-page.js';

type Api=HotelBrowserApi&IhgRequestContractCaptureApi;
type Doc={documentId:string;href:string};
const noTab=(error:unknown,id:number)=>error instanceof Error&&error.message===`No tab with id: ${id}.`;
export class IhgRequestContractBrowser implements IhgRequestContractFlowApi {
 private tabs:HotelTabs|undefined;private lease:IhgRequestContractLease|undefined;private target:string|undefined;private resolvedDestination:string|undefined;private proofReads=0;private initialRestoreAttempted=false;private request:IhgRequestContractRequest|undefined;private roomHref:string|undefined;
 constructor(private readonly api:Api,private readonly readBudgetMs=20000){}
 private async document(pin:IhgRequestContractPin,signal?:AbortSignal):Promise<Doc|null>{
  const tab=await hotelBounded(this.api.tabs.get(pin.tabId),2000,signal);if(tab.windowId!==pin.windowId||tab.pendingUrl||!tab.url&&tab.status!=='complete')return null;
  let url:URL;try{url=new URL(tab.url??'');}catch{return null;}if(url.origin!=='https://www.ihg.com'||url.username||url.password)return null;
  const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:pin.tabId},injectImmediately:true,world:'ISOLATED',func:ihgAccountDocument,args:[tab.url]}),2500,signal),row=rows.length===1?rows[0]:undefined;
  if(!row?.documentId||row.result!=='ready')return null;const current=await hotelBounded(this.api.tabs.get(pin.tabId),2000,signal);return !current.pendingUrl&&current.url===tab.url?{documentId:row.documentId,href:tab.url!}:null;
 }
 private async settled(pin:IhgRequestContractPin,signal:AbortSignal,ms=12000):Promise<Doc>{const end=Date.now()+ms;while(Date.now()<end){const doc=await this.document(pin,signal);if(doc)return doc;await hotelPause(250,signal);}throw new HotelFlowError('timeout');}
 async acquire(request:IhgRequestContractRequest,signal:AbortSignal):Promise<IhgRequestContractPin>{
  this.request=request;const tabs=this.tabs=new HotelTabs(this.api,signal,'ihg');await tabs.initialize();const id=await tabs.openIhgAccount({source:'ihg',profile:request.profile,action:'manual',expected:request.expected});
  const owned=await hotelBounded(this.api.tabs.get(id),2000,signal);if(!Number.isInteger(owned.windowId)||owned.active!==false)throw new HotelFlowError('site-changed');
  const all=await hotelBounded(this.api.tabs.query({windowId:owned.windowId!}),2500,signal),prior=all.filter(tab=>tab.windowId===owned.windowId&&tab.active===true&&tab.id!==id&&Number.isInteger(tab.id));if(prior.length!==1)throw new HotelFlowError('site-changed');
  const doc=await this.settled({tabId:id,windowId:owned.windowId!,documentId:'pending',href:'',priorActiveTabId:prior[0]!.id!},signal);
  return {tabId:id,windowId:owned.windowId!,documentId:doc.documentId,href:doc.href,priorActiveTabId:prior[0]!.id!};
 }
 async prove(pin:IhgRequestContractPin,expected:IhgRequestContractRequest['expected'],signal:AbortSignal):Promise<'authenticated'|'signed-out'|'identity-mismatch'|'changed'>{
  const tabs=this.tabs;if(!tabs)return'changed';const final=this.proofReads++>0;if(final){try{await tabs.navigate(pin.tabId,'home');}catch{return'changed';}}
  const end=Date.now()+20000;let restorePending=false;while(Date.now()<end){let state;try{state=await tabs.inspect(pin.tabId);}catch{return'changed';}if(state.state==='authenticated'){if(!final&&restorePending){try{await tabs.navigate(pin.tabId,'home');}catch{return'changed';}restorePending=false;await hotelPause(350,signal);continue;}const proof=await hotelAccountProof(expected.salt,state.identity);return proof.identityDigest===expected.identityDigest?'authenticated':'identity-mismatch';}if(state.state==='signed-out'){if(!final&&!this.initialRestoreAttempted){this.initialRestoreAttempted=true;restorePending=true;try{await tabs.navigate(pin.tabId,'login');}catch{return'changed';}await hotelPause(350,signal);continue;}return'signed-out';}if(state.state!=='pending')return'changed';await hotelPause(350,signal);}return'changed';
 }
 async register(request:IhgRequestContractRequest):Promise<void>{if(this.lease)throw new HotelFlowError('site-changed');this.lease=await registerIhgRequestContractCapture(this.api,request.nonce);}
 async activate(pin:IhgRequestContractPin,signal:AbortSignal):Promise<void>{
  const all=await hotelBounded(this.api.tabs.query({windowId:pin.windowId}),2500,signal),owned=all.find(tab=>tab.id===pin.tabId),prior=all.find(tab=>tab.id===pin.priorActiveTabId);
  if(!owned||owned.windowId!==pin.windowId||owned.active!==false||!prior||prior.windowId!==pin.windowId||prior.active!==true)throw new HotelFlowError('site-changed');
  await hotelBounded(this.api.tabs.update(pin.tabId,{active:true}),5000,signal);const after=await hotelBounded(this.api.tabs.get(pin.tabId),2000,signal);if(after.windowId!==pin.windowId||after.active!==true)throw new HotelFlowError('site-changed');
 }
 private async action(pin:IhgRequestContractPin,doc:Doc,request:IhgRequestContractRequest,action:IhgSearchFormAction,signal:AbortSignal,progress?:(result:IhgSearchFormResult)=>void){
  const end=Date.now()+12000;while(Date.now()<end){const current=await this.document(pin,signal);if(!current||current.documentId!==doc.documentId||current.href!==doc.href)throw new HotelFlowError('site-changed');const payload=action==='submit'?{operationId:request.nonce,query:request.query,action,captureArmed:true as const}:{operationId:request.nonce,query:request.query,action:action as Exclude<IhgSearchFormAction,'submit'>};const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[doc.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgSearchPage,args:[doc.href,payload]}),6000,signal),row=rows.length===1?rows[0]:undefined;if(row?.documentId!==doc.documentId||!validIhgSearchFormResult(row.result,request.query))throw new HotelFlowError('site-changed');progress?.(row.result);if(!['ready','acted','pending','submitted'].includes(row.result.status))throw new HotelFlowError('site-changed');if(action==='submit'||row.result.status!=='pending'&&(action!=='select-check-in'||row.result.readiness.checkIn)&&(action!=='select-check-out'||row.result.readiness.checkOut))return row.result;await hotelPause(250,signal);}throw new HotelFlowError('timeout');
 }
 async arm(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal,report:(update:IhgRequestContractPreparationUpdate)=>void):Promise<void>{
  report({settle:'pending'});const doc=await this.settled(pin,signal);report({settle:'ready'});
  if(request.mode==='observe'){
   const target=ihgDirectResultsUrl(request.query),resolved=request.query.destination;if(!target||!await armIhgRequestContractCapture(this.api,{tabId:pin.tabId,documentId:doc.documentId,href:doc.href},target,request.nonce,Date.now()+60000,request.query,resolved))throw new HotelFlowError('site-changed');this.target=target;this.resolvedDestination=resolved;pin.documentId=doc.documentId;pin.href=doc.href;report({directTargetArmed:true});return;
  }
  let result;for(const action of ['inspect','fill-destination','select-destination','open-dates','select-check-in','select-check-out','open-guests','set-guests','close-guests','verify'] as IhgSearchFormAction[]){result=await this.action(pin,doc,request,action,signal,value=>{const form:IhgRequestContractFormRecord={status:value.status,reason:value.reason,readiness:{...value.readiness},calendarAdvances:{...value.calendarAdvances},resolvedDestinationPresent:value.resolvedDestination!==null};report({lastAction:action,form});});}if(result?.status!=='ready'||!result.resolvedDestination)throw new HotelFlowError('site-changed');
  // Native-two-room: the landing is the site's own, so the marker carries classes.
  if(request.mode==='native-two-room'){if(!await armIhgNativeTwoRoomLanding(this.api,{tabId:pin.tabId,documentId:doc.documentId,href:doc.href},request.nonce,Date.now()+60000,request.query,result.resolvedDestination))throw new HotelFlowError('site-changed');this.target=undefined;this.resolvedDestination=result.resolvedDestination;pin.documentId=doc.documentId;pin.href=doc.href;return;}
  const target=ihgDirectResultsUrl({...request.query,destination:result.resolvedDestination});if(!target||!await armIhgRequestContractCapture(this.api,{tabId:pin.tabId,documentId:doc.documentId,href:doc.href},target,request.nonce,Date.now()+60000,request.query,result.resolvedDestination))throw new HotelFlowError('site-changed');this.target=target;this.resolvedDestination=result.resolvedDestination;pin.documentId=doc.documentId;pin.href=doc.href;
 }
 async submit(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<void>{if(request.mode==='observe'){if(!this.target||await this.activeTab(pin)!==pin.tabId)throw new HotelFlowError('site-changed');const tab=await hotelBounded(this.api.tabs.update(pin.tabId,{url:this.target}),5000,signal);if(tab.id!==pin.tabId||tab.windowId!==pin.windowId||tab.active!==true)throw new HotelFlowError('site-changed');return;}const doc={documentId:pin.documentId,href:pin.href};try{await this.action(pin,doc,request,'submit',signal);}catch(error){const tab=await this.api.tabs.get(pin.tabId).catch(()=>null);if(!tab||tab.url===doc.href)throw error;}}
 private resultsMatches(href:string):boolean{try{if(!this.target)return false;const a=new URL(href),b=new URL(this.target);if(a.origin!==b.origin||a.pathname!==b.pathname||a.username||a.password||a.hash)return false;for(const [key,value] of b.searchParams)if(a.searchParams.getAll(key).length!==1||a.searchParams.get(key)!==value)return false;return a.searchParams.size<=b.searchParams.size+2;}catch{return false;}}
 private async resultDoc(pin:IhgRequestContractPin,signal?:AbortSignal):Promise<Doc|null>{const tab=await hotelBounded(this.api.tabs.get(pin.tabId),2000,signal);if(tab.windowId!==pin.windowId||tab.pendingUrl||!tab.url||!this.resultsMatches(tab.url))return null;const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:pin.tabId},injectImmediately:true,world:'ISOLATED',func:(href:string)=>window===window.top&&location.href===href&&location.origin==='https://www.ihg.com'&&(document.readyState==='interactive'||document.readyState==='complete'),args:[tab.url]}),2500,signal),row=rows.length===1?rows[0]:undefined;return row?.result===true&&typeof row.documentId==='string'?{documentId:row.documentId,href:tab.url}:null;}
 async read(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<IhgRequestContractSnapshot>{const end=Date.now()+this.readBudgetMs,resolved=this.resolvedDestination;if(!resolved)throw new HotelFlowError('site-changed');let partial:IhgRequestContractSnapshot|undefined;while(Date.now()<end){const doc=await this.resultDoc(pin,signal);if(doc){const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[doc.documentId]},injectImmediately:true,world:'MAIN',func:ihgRequestContractObserver,args:['read',request.nonce,doc.href,request.query,resolved]}),5000,signal),row=rows.length===1?rows[0]:undefined;if(row?.documentId===doc.documentId&&validIhgRequestContractSnapshot(row.result)){pin.documentId=doc.documentId;pin.href=doc.href;const value=row.result;partial=value;if(value.closed||value.observations.every(found=>found.observed&&found.responseStatusClass!=='pending'&&found.catalogChain!=='pending'))return value;}}await hotelPause(Math.min(400,Math.max(1,end-Date.now())),signal);}if(signal.aborted)throw new HotelFlowError('cancelled');if(partial)return partial;throw new HotelFlowError('timeout');}
 async stop(pin:IhgRequestContractPin,request:IhgRequestContractRequest):Promise<IhgRequestContractSnapshot|null>{const doc=await this.resultDoc(pin),resolved=this.resolvedDestination;if(!doc||!resolved)return null;const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[doc.documentId]},injectImmediately:true,world:'MAIN',func:ihgRequestContractObserver,args:['stop',request.nonce,doc.href,request.query,resolved]}),5000),row=rows.length===1?rows[0]:undefined;return row?.documentId===doc.documentId&&validIhgRequestContractSnapshot(row.result)?row.result:null;}
 async unregister(request:IhgRequestContractRequest):Promise<void>{const lease=this.lease;if(!lease||lease.nonce!==request.nonce)throw new HotelFlowError('site-changed');await unregisterIhgRequestContractCapture(this.api,lease);this.lease=undefined;}
 async activeTab(pin:IhgRequestContractPin):Promise<number|null>{const all=await hotelBounded(this.api.tabs.query({windowId:pin.windowId}),2500),active=all.filter(tab=>tab.windowId===pin.windowId&&tab.active===true&&Number.isInteger(tab.id));return active.length===1?active[0]!.id!:null;}
 async priorAvailable(pin:IhgRequestContractPin):Promise<boolean>{try{const tab=await hotelBounded(this.api.tabs.get(pin.priorActiveTabId),2000);return tab.windowId===pin.windowId;}catch(error){if(noTab(error,pin.priorActiveTabId))return false;throw error;}}
 async restore(pin:IhgRequestContractPin):Promise<void>{const updated=await hotelBounded(this.api.tabs.update(pin.priorActiveTabId,{active:true}),5000);if(updated.windowId!==pin.windowId||updated.active!==true)throw new HotelFlowError('site-changed');}
 async close(_pin:IhgRequestContractPin):Promise<void>{if(!this.tabs||!await this.tabs.close(10000))throw new HotelFlowError('cleanup-failed');this.tabs=undefined;}
 // Native-two-room steps. None activates, focuses or issues an offers request; the
 // only navigation after the native submit is to the site's own room link.
 async landing(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<{state:'landed'|'mismatch'|'not-navigated';classes:IhgNativeLandingClasses|null}>{
  const end=Date.now()+20000,start=pin.href;
  while(Date.now()<end){
   const tab=await hotelBounded(this.api.tabs.get(pin.tabId),2000,signal);if(tab.windowId!==pin.windowId||tab.active)throw new HotelFlowError('site-changed');
   if(!tab.pendingUrl&&tab.url&&tab.url!==start){
    const classes=ihgNativeTwoRoomLandingClasses(tab.url,request.query);if(!classes)return {state:'mismatch',classes:null};
    if(classes.path!=='results'||classes.dates!=='match'||classes.rooms!=='two'||classes.children!=='zero'||classes.adults==='other')return {state:'mismatch',classes};
    this.target=tab.url;const doc=await this.resultDoc(pin,signal);if(doc){pin.documentId=doc.documentId;pin.href=doc.href;return {state:'landed',classes};}
   }
   await hotelPause(250,signal);
  }
  return {state:'not-navigated',classes:null};
 }
 async anchor(pin:IhgRequestContractPin,_request:IhgRequestContractRequest,signal:AbortSignal):Promise<'selected'|'none'|'ambiguous'|'changed'>{
  const end=Date.now()+20000;
  while(Date.now()<end){
   const doc=await this.resultDoc(pin,signal);if(!doc||doc.documentId!==pin.documentId||doc.href!==pin.href)return 'changed';
   const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[doc.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgNativeRoomAnchor,args:[doc.href]}),2500,signal),row=rows.length===1?rows[0]:undefined;
   if(row?.documentId!==doc.documentId||!row.result)return 'changed';const found=row.result;
   if(found.status==='selected'){this.roomHref=found.href;return 'selected';}if(found.status!=='none')return found.status;
   await hotelPause(500,signal);
  }
  return 'none';
 }
 async room(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<void>{
  const href=this.roomHref,resolved=this.resolvedDestination;if(!href||!resolved)throw new HotelFlowError('site-changed');
  if(!await armIhgRequestContractCapture(this.api,{tabId:pin.tabId,documentId:pin.documentId,href:pin.href},href,request.nonce,Date.now()+60000,request.query,resolved))throw new HotelFlowError('site-changed');
  this.target=href;const tab=await hotelBounded(this.api.tabs.update(pin.tabId,{url:href}),5000,signal);if(tab.id!==pin.tabId||tab.windowId!==pin.windowId||tab.active)throw new HotelFlowError('site-changed');
 }
 async scope(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<IhgNativeOffersScope|null>{
  // The response projection may finish after the status; wait briefly for it.
  const end=Date.now()+5000;let last:IhgNativeOffersScope|null=null;
  while(Date.now()<end){
   const doc=await this.resultDoc(pin,signal);if(!doc||doc.documentId!==pin.documentId)return null;
   const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[doc.documentId]},injectImmediately:true,world:'MAIN',func:ihgRequestContractScope,args:[request.nonce,doc.href]}),2500,signal),row=rows.length===1?rows[0]:undefined;
   if(row?.documentId!==doc.documentId||!validIhgNativeOffersScope(row.result))return null;last=row.result;if(last.response.state!=='pending')return last;
   await hotelPause(250,signal);
  }
  return last;
 }
}
