import {ihgCaptureObserver,validIhgCaptureSnapshot,type IhgCaptureSnapshot} from './ihg-capture-observer.js';

export const ihgDocumentCaptureVersion=1;
export const ihgDocumentCaptureMarker='personal-assistant:ihg-document-capture:v1';
export const ihgDocumentCaptureScript='ihg-document-capture-main.js';

export interface IhgDocumentCaptureLease {id:string;nonce:string}
export interface IhgDocumentCapturePin {tabId:number;documentId:string;href:string}
export interface IhgDocumentCaptureCorrelation {
 catalogHotelCodes:string[];offersHotelCodes:string[];pairedHotelCodes:string[];
 startDate:string;endDate:string;
}
export interface IhgDocumentCaptureMarker {nonce:string;target:string}
interface IhgDocumentCaptureStorage {getItem(key:string):string|null;removeItem(key:string):void}

interface IhgDocumentCaptureScripting {
 registerContentScripts(scripts:{id:string;js:[string];matches:['https://www.ihg.com/hotels/us/en/find-hotels/*'];runAt:'document_start';world:'MAIN';allFrames:false;persistAcrossSessions:false}[]):Promise<void>;
 unregisterContentScripts(filter:{ids:[string]}):Promise<void>;
 executeScript<T>(options:{target:{tabId:number;documentIds:[string]};injectImmediately:true;world:'ISOLATED';func:(...args:any[])=>T;args:any[]}):Promise<{result?:T;documentId?:string}[]>;
}
export interface IhgDocumentCaptureApi {scripting:IhgDocumentCaptureScripting}

const nonce=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const scriptId=(value:string)=>`pa-ihg-document-${value}`;

/**
 * Registers a dormant document-start script for one operation. Chrome does not
 * offer tab-scoped dynamic content-script registration, so the page-side marker
 * is the authority: other IHG tabs execute only the fixed marker check.
 *
 * This lease is intentionally not wired to a command or capability. A caller
 * must unregister it in a finally block and treat unregister failure as cleanup
 * failure before any captured evidence can be accepted.
 */
export async function registerIhgDocumentCapture(api:IhgDocumentCaptureApi,value:string):Promise<IhgDocumentCaptureLease>{
 if(!nonce(value))throw Error('invalid-ihg-document-capture-nonce');
 const id=scriptId(value);
 await api.scripting.registerContentScripts([{id,js:[ihgDocumentCaptureScript],matches:['https://www.ihg.com/hotels/us/en/find-hotels/*'],runAt:'document_start',world:'MAIN',allFrames:false,persistAcrossSessions:false}]);
 return {id,nonce:value};
}

export async function unregisterIhgDocumentCapture(api:IhgDocumentCaptureApi,lease:IhgDocumentCaptureLease):Promise<void>{
 if(!nonce(lease?.nonce)||lease.id!==scriptId(lease.nonce))throw Error('invalid-ihg-document-capture-lease');
 await api.scripting.unregisterContentScripts({ids:[lease.id]});
}

/** Serialized into the already-pinned, owned IHG document. */
export function ihgArmDocumentCapture(currentHref:string,nextHref:string,value:string,expiresAt:number):boolean{
 try{
  if(window!==window.top||location.href!==currentHref||location.origin!=='https://www.ihg.com'||typeof value!=='string'||!/^[a-f0-9]{32}$/.test(value)||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||expiresAt>Date.now()+120000)return false;
  const current=new URL(currentHref),next=new URL(nextHref);
  if(current.origin!=='https://www.ihg.com'||current.username||current.password||next.origin!=='https://www.ihg.com'||next.username||next.password||next.hash||next.href!==nextHref||next.search.length>4096||!['/hotels/us/en/find-hotels/hotel-search','/hotels/us/en/find-hotels/select-roomrate'].includes(next.pathname))return false;
  const record={version:1,nonce:value,target:nextHref,expiresAt};
  sessionStorage.setItem('personal-assistant:ihg-document-capture:v1',JSON.stringify(record));
  return sessionStorage.getItem('personal-assistant:ihg-document-capture:v1')===JSON.stringify(record);
 }catch{return false;}
}

export async function armIhgDocumentCapture(api:IhgDocumentCaptureApi,pin:IhgDocumentCapturePin,nextHref:string,value:string,expiresAt:number):Promise<boolean>{
 if(!Number.isSafeInteger(pin.tabId)||pin.tabId<0||typeof pin.documentId!=='string'||!pin.documentId||typeof pin.href!=='string'||!nonce(value))return false;
 const rows=await api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgArmDocumentCapture,args:[pin.href,nextHref,value,expiresAt]});
 return rows.length===1&&rows[0]?.documentId===pin.documentId&&rows[0]?.result===true;
}

export function consumeIhgDocumentCaptureMarker(storage:IhgDocumentCaptureStorage,href:string,origin:string,now:number):IhgDocumentCaptureMarker|null{
 try{
  if(origin!=='https://www.ihg.com'||!Number.isSafeInteger(now)||now<=0)return null;
  const raw=storage.getItem(ihgDocumentCaptureMarker);if(raw===null)return null;
  storage.removeItem(ihgDocumentCaptureMarker);
  const record=JSON.parse(raw) as unknown;
  if(record===null||typeof record!=='object'||Array.isArray(record)||Object.keys(record).sort().join(',')!=='expiresAt,nonce,target,version')return null;
  const value=record as {version?:unknown;nonce?:unknown;target?:unknown;expiresAt?:unknown};
  if(value.version!==1||typeof value.nonce!=='string'||!/^[a-f0-9]{32}$/.test(value.nonce)||typeof value.target!=='string'||value.target!==href||!Number.isSafeInteger(value.expiresAt)||Number(value.expiresAt)<=now||Number(value.expiresAt)>now+120000)return null;
  const target=new URL(value.target);if(target.origin!=='https://www.ihg.com'||target.username||target.password||target.hash||target.search.length>4096||!['/hotels/us/en/find-hotels/hotel-search','/hotels/us/en/find-hotels/select-roomrate'].includes(target.pathname))return null;
  return {nonce:value.nonce,target:value.target};
 }catch{return null;}
}

/**
 * Document-start entry point. It consumes the exact tab-local marker before
 * installing wrappers. No marker means no mutation, observation or event.
 */
export function ihgDocumentCaptureMain():IhgCaptureSnapshot|null{
 try{
  if(window!==window.top||location.origin!=='https://www.ihg.com')return null;
  const marker=consumeIhgDocumentCaptureMarker(sessionStorage,location.href,location.origin,Date.now());
  return marker?ihgCaptureObserver('begin',marker.nonce,marker.target):null;
 }catch{return null;}
}

/**
 * Correlates only reduced endpoint evidence. Hotel-code samples are capped by
 * the observer, so this is not a complete catalog, a room quote, destination
 * proof, or authorization to publish a price.
 */
export function correlateIhgDocumentCapture(snapshot:unknown,checkIn:string,checkOut:string):IhgDocumentCaptureCorrelation|null{
 const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(Date.parse(value+'T00:00:00Z')).toISOString().slice(0,10)===value;
 if(!validIhgCaptureSnapshot(snapshot)||snapshot.truncated||snapshot.observations.length!==2||!validDate(checkIn)||!validDate(checkOut)||checkOut<=checkIn||snapshot.observations.some(row=>row.startedMs<snapshot.installedMs))return null;
 const catalogs=snapshot.observations.filter(row=>row.endpoint==='hotel-info'&&row.state==='projected'&&row.status!==null&&row.status>=200&&row.status<300&&row.hotelCount!==null&&row.hotelCount>0&&row.hotelCodes.length>0);
 const offers=snapshot.observations.filter(row=>row.endpoint==='offers'&&row.state==='projected'&&row.status!==null&&row.status>=200&&row.status<300&&row.startDate===checkIn&&row.endDate===checkOut&&row.hotelCount!==null&&row.hotelCount>0&&row.productCount!==null&&row.productCount>0&&row.hotelCodes.length>0);
 if(catalogs.length!==1||offers.length!==1)return null;
 const catalogHotelCodes=[...catalogs[0]!.hotelCodes],offersHotelCodes=[...offers[0]!.hotelCodes],set=new Set(offersHotelCodes),pairedHotelCodes=catalogHotelCodes.filter(code=>set.has(code));
 if(!pairedHotelCodes.length)return null;
 return {catalogHotelCodes,offersHotelCodes,pairedHotelCodes,startDate:checkIn,endDate:checkOut};
}
