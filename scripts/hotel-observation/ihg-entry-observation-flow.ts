import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {ihgAccountDocument} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';

export const ihgEntryRoutes=['blank-or-extension','reservation-home','dated-search-results','locale-reservation-home','locale-dated-search-results','unrecognized-same-origin','cross-origin','malformed'] as const;
export const ihgEntryReadiness=['pending','loading','ready','untrusted','unavailable'] as const;
export const ihgEntryReasons=['stable-entry','blank-or-extension','unrecognized-route','cross-origin','malformed-metadata','document-limit','sample-limit','timeout','permission-required','browser-required','cancelled','network-error','cleanup-failed'] as const;
export type IhgEntryRoute=typeof ihgEntryRoutes[number];
export type IhgEntryReadiness=typeof ihgEntryReadiness[number];
export type IhgEntryReason=typeof ihgEntryReasons[number];
export interface IhgEntrySample {route:IhgEntryRoute;readiness:IhgEntryReadiness;epoch:number|null}
export interface IhgEntryObservationRequest {source:'ihg';profile:string}
export interface IhgEntryObservationRun {id:string;request:IhgEntryObservationRequest}
export interface IhgEntryObservationResult {kind:'hotel-ihg-entry-observation-v1';source:'ihg';profile:string;reason:IhgEntryReason;elapsedMs:number;cleanupComplete:boolean;sampleCount:number;documentEpochs:number;samples:IhgEntrySample[]}

export function classifyIhgEntryUrl(value:unknown,extensionOrigin:string):IhgEntryRoute {
 if(typeof value!=='string'||value.length>8192)return 'malformed';
 if(value==='about:blank'||value.startsWith(extensionOrigin+'/'))return 'blank-or-extension';
 let url:URL;try{url=new URL(value);}catch{return 'malformed';}
 if(url.username||url.password)return 'malformed';
 if(url.origin!=='https://www.ihg.com')return 'cross-origin';
 if(url.pathname==='/hotels/us/en/reservation')return 'reservation-home';
 if(url.pathname==='/hotels/us/en/find-hotels/hotel-search')return 'dated-search-results';
 if(/^\/hotels\/[a-z]{2}\/[a-z]{2}\/reservation$/.test(url.pathname))return 'locale-reservation-home';
 if(/^\/hotels\/[a-z]{2}\/[a-z]{2}\/find-hotels\/hotel-search$/.test(url.pathname))return 'locale-dated-search-results';
 return 'unrecognized-same-origin';
}
export function validIhgEntryObservationRequest(value:unknown):value is IhgEntryObservationRequest{return exactKeys(value,['source','profile'])&&value.source==='ihg'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile);}
export function parseIhgEntryObservationRun(value:unknown):IhgEntryObservationRun|null {
 if(!exactKeys(value,['type','id','source','profile'])||value.type!=='probe-run'||typeof value.id!=='string'||!/^[a-f0-9]{32}$/.test(value.id))return null;
 const request={source:value.source,profile:value.profile};return validIhgEntryObservationRequest(request)?{id:value.id,request}:null;
}
export function validIhgEntryObservationResult(value:unknown,request:Pick<IhgEntryObservationRequest,'source'|'profile'>):value is IhgEntryObservationResult {
 if(!exactKeys(value,['kind','source','profile','reason','elapsedMs','cleanupComplete','sampleCount','documentEpochs','samples']))return false;
 const v=value as IhgEntryObservationResult;
 if(v.kind!=='hotel-ihg-entry-observation-v1'||v.source!=='ihg'||request.source!=='ihg'||v.profile!==request.profile||!ihgEntryReasons.includes(v.reason)||!Number.isSafeInteger(v.elapsedMs)||v.elapsedMs<0||v.elapsedMs>20000||typeof v.cleanupComplete!=='boolean'||!Number.isSafeInteger(v.sampleCount)||v.sampleCount<0||v.sampleCount>20||!Number.isSafeInteger(v.documentEpochs)||v.documentEpochs<0||v.documentEpochs>4||!Array.isArray(v.samples)||v.samples.length!==v.sampleCount)return false;
 if(!v.samples.every(sample=>exactKeys(sample,['route','readiness','epoch'])&&ihgEntryRoutes.includes(sample.route)&&ihgEntryReadiness.includes(sample.readiness)&&(sample.epoch===null||Number.isSafeInteger(sample.epoch)&&sample.epoch>=0&&sample.epoch<4)))return false;
 if(v.reason==='stable-entry'&&(!v.cleanupComplete||v.samples.length<2||v.samples.at(-1)?.readiness!=='ready'))return false;
 if((v.reason==='cleanup-failed')!==!v.cleanupComplete)return false;
 return new TextEncoder().encode(JSON.stringify(v)).byteLength<=4096;
}

class ObservationStop extends Error {constructor(readonly reason:IhgEntryReason){super(reason);}}
const accepted=(route:IhgEntryRoute)=>['reservation-home','dated-search-results','locale-reservation-home','locale-dated-search-results'].includes(route);

export async function performIhgEntryObservation(request:IhgEntryObservationRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<IhgEntryObservationResult>{
 if(!validIhgEntryObservationRequest(request))throw new ObservationStop('malformed-metadata');
 const started=Date.now(),controller=new AbortController();let deadlineExpired=false;const abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const timer=setTimeout(()=>{deadlineExpired=true;controller.abort();},10000);
 const out:IhgEntryObservationResult={kind:'hotel-ihg-entry-observation-v1',source:'ihg',profile:request.profile,reason:'timeout',elapsedMs:0,cleanupComplete:false,sampleCount:0,documentEpochs:0,samples:[]};
 const owner=new HotelTabs(api,controller.signal,'ihg');const documents=new Map<string,number>();let tabId:number|undefined,lastStable:string|undefined;
 const stopFor=(route:IhgEntryRoute):IhgEntryReason=>route==='blank-or-extension'?'blank-or-extension':route==='unrecognized-same-origin'?'unrecognized-route':route==='cross-origin'?'cross-origin':'malformed-metadata';
 try{
  await owner.initialize();tabId=await owner.open('home');
  for(let index=0;index<20;index++){
   const tab=await hotelBounded(api.tabs.get(tabId),2000,controller.signal);
   const href=tab.pendingUrl??tab.url,route=classifyIhgEntryUrl(href,'chrome-extension://'+api.runtime.id);
   if(!accepted(route)){
    const readiness: IhgEntryReadiness=route==='blank-or-extension'?'pending':'unavailable';out.samples.push({route,readiness,epoch:null});throw new ObservationStop(stopFor(route));
   }
   let readiness:IhgEntryReadiness='pending',epoch:number|null=null,documentId:string|undefined;
   if(!tab.pendingUrl&&tab.url){
    const pinnedHref=tab.url,reads=await hotelBounded(api.scripting.executeScript({target:{tabId},injectImmediately:true,world:'ISOLATED',func:ihgAccountDocument,args:[pinnedHref]}),2500,controller.signal);
    const row=reads.length===1?reads[0]:undefined;documentId=row?.documentId;
    if(row?.result==='ready'||row?.result==='loading'||row?.result==='untrusted')readiness=row.result;else readiness='unavailable';
    const after=await hotelBounded(api.tabs.get(tabId),2000,controller.signal);
    if(after.pendingUrl||after.url!==pinnedHref){lastStable=undefined;out.samples.push({route,readiness:'pending',epoch:null});if(index===19)throw new ObservationStop('sample-limit');await hotelPause(250,controller.signal);continue;}
    if(documentId){if(!documents.has(documentId)){if(documents.size>=4)throw new ObservationStop('document-limit');documents.set(documentId,documents.size);}epoch=documents.get(documentId)!;}
   }
   out.samples.push({route,readiness,epoch});
   if(readiness==='untrusted'||readiness==='unavailable')throw new ObservationStop('malformed-metadata');
   const key=readiness==='ready'&&documentId?tab.url+':'+documentId:undefined;
   if(key&&key===lastStable){out.reason='stable-entry';break;}lastStable=key;
   if(index===19)throw new ObservationStop('sample-limit');
   await hotelPause(250,controller.signal);
  }
 }catch(error){
  if(out.reason!=='stable-entry')out.reason=signal.aborted?'cancelled':deadlineExpired?'timeout':error instanceof ObservationStop?error.reason:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout','network-error'].includes(error.reason)?error.reason as IhgEntryReason:'network-error';
 }finally{
  clearTimeout(timer);out.cleanupComplete=await owner.close(10000);signal.removeEventListener('abort',abort);controller.abort();
 }
 if(!out.cleanupComplete)out.reason='cleanup-failed';else if(signal.aborted)out.reason='cancelled';else if(deadlineExpired)out.reason='timeout';out.sampleCount=out.samples.length;out.documentEpochs=documents.size;out.elapsedMs=Math.min(20000,Math.max(0,Date.now()-started));return out;
}
