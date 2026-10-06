import {ihgRequestContractObserver} from './ihg-request-contract-observer.js';
import {validIhgNativeTwoRoomQuery,validIhgSearchFormQuery,type IhgSearchFormQuery} from './ihg-search-page.js';
const validContractQuery=(value:unknown):value is IhgSearchFormQuery=>validIhgSearchFormQuery(value)||validIhgNativeTwoRoomQuery(value);
import type {IhgRequestContractSnapshot} from './ihg-request-contract-protocol.js';

export const ihgRequestContractMarker='personal-assistant:ihg-request-contract:v1';
export const ihgRequestContractScript='ihg-request-contract-main.js';
export interface IhgRequestContractLease {id:string;nonce:string}
export interface IhgRequestContractPin {tabId:number;documentId:string;href:string}
interface Storage {getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void}
interface Scripting {
 registerContentScripts(scripts:{id:string;js:[string];matches:['https://www.ihg.com/hotels/us/en/find-hotels/*'];runAt:'document_start';world:'MAIN';allFrames:false;persistAcrossSessions:false}[]):Promise<void>;
 unregisterContentScripts(filter:{ids:[string]}):Promise<void>;
 executeScript<T>(options:{target:{tabId:number;documentIds:[string]};injectImmediately:true;world:'ISOLATED';func:(...args:any[])=>T;args:any[]}):Promise<{result?:T;documentId?:string}[]>;
}
export interface IhgRequestContractCaptureApi {scripting:Scripting}
export interface IhgRequestContractMarkerRecord {nonce:string;target:string;query:IhgSearchFormQuery;resolvedDestination:string}

const validNonce=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const id=(nonce:string)=>`pa-ihg-request-contract-${nonce}`;
export async function registerIhgRequestContractCapture(api:IhgRequestContractCaptureApi,nonce:string):Promise<IhgRequestContractLease>{
 if(!validNonce(nonce))throw Error('invalid-ihg-request-contract-nonce');const lease={id:id(nonce),nonce};
 await api.scripting.registerContentScripts([{id:lease.id,js:[ihgRequestContractScript],matches:['https://www.ihg.com/hotels/us/en/find-hotels/*'],runAt:'document_start',world:'MAIN',allFrames:false,persistAcrossSessions:false}]);return lease;
}
export async function unregisterIhgRequestContractCapture(api:IhgRequestContractCaptureApi,lease:IhgRequestContractLease):Promise<void>{if(!validNonce(lease?.nonce)||lease.id!==id(lease.nonce))throw Error('invalid-ihg-request-contract-lease');await api.scripting.unregisterContentScripts({ids:[lease.id]});}

export function ihgArmRequestContract(currentHref:string,nextHref:string,nonce:string,expiresAt:number,query:IhgSearchFormQuery,resolvedDestination:string):boolean{
 try{
  const q=query as unknown as Record<string,unknown>;
  const validQuery=!!q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).sort().join(',')==='adults,checkIn,checkOut,children,currency,destination,rooms'&&typeof q.destination==='string'&&q.destination.length>0&&q.destination.length<=75&&q.destination.replace(/\s+/g,' ').trim()===q.destination&&!/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(q.destination)&&typeof q.checkIn==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(q.checkIn)&&Number.isFinite(Date.parse(q.checkIn))&&new Date(Date.parse(q.checkIn)).toISOString().slice(0,10)===q.checkIn&&typeof q.checkOut==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(q.checkOut)&&Number.isFinite(Date.parse(q.checkOut))&&new Date(Date.parse(q.checkOut)).toISOString().slice(0,10)===q.checkOut&&q.checkOut>q.checkIn&&(Date.parse(q.checkOut)-Date.parse(q.checkIn))/86400000<=365&&Number.isSafeInteger(q.adults)&&Number(q.adults)>=1&&Number(q.adults)<=4&&(q.rooms===1||q.rooms===2&&q.adults===3)&&q.children===0&&q.currency==='USD';
  const resolvedOk=typeof resolvedDestination==='string'&&resolvedDestination.length>0&&resolvedDestination.length<=160&&resolvedDestination.replace(/\s+/g,' ').trim()===resolvedDestination&&!/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(resolvedDestination);
  if(window!==window.top||location.href!==currentHref||location.origin!=='https://www.ihg.com'||typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||expiresAt>Date.now()+120000||!validQuery||!resolvedOk)return false;
  const current=new URL(currentHref),next=new URL(nextHref);if(current.origin!=='https://www.ihg.com'||current.username||current.password||next.origin!=='https://www.ihg.com'||next.username||next.password||next.hash||next.href!==nextHref||next.search.length>4096||!['/hotels/us/en/find-hotels/hotel-search','/hotels/us/en/find-hotels/select-roomrate'].includes(next.pathname))return false;
  const record={version:1,nonce,target:nextHref,expiresAt,query,resolvedDestination};const text=JSON.stringify(record),marker='personal-assistant:ihg-request-contract:v1';if(new TextEncoder().encode(text).byteLength>8192)return false;sessionStorage.setItem(marker,text);return sessionStorage.getItem(marker)===text;
 }catch{return false;}
}
export async function armIhgRequestContractCapture(api:IhgRequestContractCaptureApi,pin:IhgRequestContractPin,nextHref:string,nonce:string,expiresAt:number,query:IhgSearchFormQuery,resolvedDestination:string):Promise<boolean>{
 if(!Number.isSafeInteger(pin.tabId)||pin.tabId<0||typeof pin.documentId!=='string'||!pin.documentId||typeof pin.href!=='string'||!validNonce(nonce)||!validContractQuery(query)||typeof resolvedDestination!=='string')return false;
 const rows=await api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgArmRequestContract,args:[pin.href,nextHref,nonce,expiresAt,query,resolvedDestination]});return rows.length===1&&rows[0]?.documentId===pin.documentId&&rows[0]?.result===true;
}
// Native-two-room landing (developer only): the next native navigation is not known
// in advance, so the one-shot marker carries classes instead of a target: the owned
// top frame, nonce, expiry, origin and results path, the requested date parameters,
// two rooms, no children, and an adults value equal to the input or the input times
// rooms. The first find-hotels document consumes it whether or not it matches.
export function ihgArmNativeTwoRoomLanding(currentHref:string,nonce:string,expiresAt:number,query:IhgSearchFormQuery,resolvedDestination:string):boolean{
 try{
  const q=query as unknown as Record<string,unknown>;
  const validQuery=!!q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).sort().join(',')==='adults,checkIn,checkOut,children,currency,destination,rooms'&&typeof q.destination==='string'&&q.destination.length>0&&q.destination.length<=75&&!/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}/i.test(q.destination)&&typeof q.checkIn==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(q.checkIn)&&Number.isFinite(Date.parse(q.checkIn))&&new Date(Date.parse(q.checkIn)).toISOString().slice(0,10)===q.checkIn&&typeof q.checkOut==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(q.checkOut)&&Number.isFinite(Date.parse(q.checkOut))&&new Date(Date.parse(q.checkOut)).toISOString().slice(0,10)===q.checkOut&&(Date.parse(String(q.checkOut))-Date.parse(String(q.checkIn)))/86400000===4&&q.rooms===2&&q.adults===3&&q.children===0&&q.currency==='USD';
  const resolvedOk=typeof resolvedDestination==='string'&&resolvedDestination.length>0&&resolvedDestination.length<=160&&resolvedDestination.replace(/\s+/g,' ').trim()===resolvedDestination&&!/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(resolvedDestination);
  if(window!==window.top||location.href!==currentHref||location.origin!=='https://www.ihg.com'||typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||expiresAt>Date.now()+120000||!validQuery||!resolvedOk)return false;
  const record={version:2,nonce,expiresAt,query,resolvedDestination},text=JSON.stringify(record),marker='personal-assistant:ihg-request-contract:v1';if(new TextEncoder().encode(text).byteLength>8192)return false;sessionStorage.setItem(marker,text);return sessionStorage.getItem(marker)===text;
 }catch{return false;}
}
export async function armIhgNativeTwoRoomLanding(api:IhgRequestContractCaptureApi,pin:IhgRequestContractPin,nonce:string,expiresAt:number,query:IhgSearchFormQuery,resolvedDestination:string):Promise<boolean>{
 if(!Number.isSafeInteger(pin.tabId)||pin.tabId<0||typeof pin.documentId!=='string'||!pin.documentId||typeof pin.href!=='string'||!validNonce(nonce)||!validIhgNativeTwoRoomQuery(query)||typeof resolvedDestination!=='string')return false;
 const rows=await api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgArmNativeTwoRoomLanding,args:[pin.href,nonce,expiresAt,query,resolvedDestination]});return rows.length===1&&rows[0]?.documentId===pin.documentId&&rows[0]?.result===true;
}
/** Finite classes of a native-two-room results URL against the requested query. */
export function ihgNativeTwoRoomLandingClasses(href:string,query:IhgSearchFormQuery):{path:'results'|'other';dates:'match'|'mismatch';rooms:'two'|'other';adults:'matches-input'|'matches-input-times-rooms'|'other';children:'zero'|'other'}|null{
 try{
  const url=new URL(href);if(url.origin!=='https://www.ihg.com'||url.username||url.password||url.hash||url.search.length>4096)return null;
  const one=(name:string)=>url.searchParams.getAll(name).length===1?url.searchParams.get(name):null,month=(value:string)=>String(Number(value.slice(5,7))-1).padStart(2,'0')+value.slice(0,4);
  const dates=one('qCiD')===String(Number(query.checkIn.slice(8)))&&one('qCoD')===String(Number(query.checkOut.slice(8)))&&one('qCiMy')===month(query.checkIn)&&one('qCoMy')===month(query.checkOut);
  const adults=one('qAdlt');
  return {path:url.pathname==='/hotels/us/en/find-hotels/hotel-search'?'results':'other',dates:dates?'match':'mismatch',rooms:one('qRms')===String(query.rooms)?'two':'other',
   adults:adults===String(query.adults)?'matches-input':adults===String(query.adults*query.rooms)?'matches-input-times-rooms':'other',children:one('qChld')==='0'?'zero':'other'};
 }catch{return null;}
}
export function consumeIhgRequestContractMarker(storage:Storage,href:string,origin:string,now:number):IhgRequestContractMarkerRecord|null{
 try{
  if(origin!=='https://www.ihg.com'||!Number.isSafeInteger(now)||now<=0)return null;const raw=storage.getItem(ihgRequestContractMarker);if(raw===null)return null;storage.removeItem(ihgRequestContractMarker);if(new TextEncoder().encode(raw).byteLength>8192)return null;
  const record=JSON.parse(raw) as Record<string,unknown>;if(!record||typeof record!=='object'||Array.isArray(record))return null;
  const safeResolved=(resolved:unknown):resolved is string=>typeof resolved==='string'&&resolved.length>=1&&resolved.length<=160&&resolved.replace(/\s+/g,' ').trim()===resolved&&!/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(resolved);
  if(record.version===2){
   // Native-two-room landing: every class must match the requested query.
   if(Object.keys(record).sort().join(',')!=='expiresAt,nonce,query,resolvedDestination,version'||!validNonce(record.nonce)||!Number.isSafeInteger(record.expiresAt)||Number(record.expiresAt)<=now||Number(record.expiresAt)>now+120000||!validIhgNativeTwoRoomQuery(record.query)||!safeResolved(record.resolvedDestination))return null;
   const classes=ihgNativeTwoRoomLandingClasses(href,record.query);
   if(!classes||classes.path!=='results'||classes.dates!=='match'||classes.rooms!=='two'||classes.children!=='zero'||classes.adults==='other')return null;
   return {nonce:record.nonce,target:href,query:record.query,resolvedDestination:record.resolvedDestination};
  }
  if(Object.keys(record).sort().join(',')!=='expiresAt,nonce,query,resolvedDestination,target,version'||record.version!==1||!validNonce(record.nonce)||typeof record.target!=='string'||typeof record.resolvedDestination!=='string'||!Number.isSafeInteger(record.expiresAt)||Number(record.expiresAt)<=now||Number(record.expiresAt)>now+120000||!validContractQuery(record.query))return null;if(!safeResolved(record.resolvedDestination))return null;
  const target=new URL(record.target),landing=new URL(href);if(target.origin!=='https://www.ihg.com'||target.username||target.password||target.hash||target.search.length>4096||!['/hotels/us/en/find-hotels/hotel-search','/hotels/us/en/find-hotels/select-roomrate'].includes(target.pathname)||landing.origin!==target.origin||landing.pathname!==target.pathname||landing.username||landing.password||landing.hash)return null;for(const [key,value] of target.searchParams)if(landing.searchParams.getAll(key).length!==1||landing.searchParams.get(key)!==value)return null;if(landing.searchParams.size>target.searchParams.size+2)return null;
  return {nonce:record.nonce,target:href,query:record.query,resolvedDestination:record.resolvedDestination};
 }catch{return null;}
}
export function ihgRequestContractCaptureMain():IhgRequestContractSnapshot|null{
 try{if(window!==window.top||location.origin!=='https://www.ihg.com')return null;const marker=consumeIhgRequestContractMarker(sessionStorage,location.href,location.origin,Date.now());return marker?ihgRequestContractObserver('begin',marker.nonce,marker.target,marker.query,marker.resolvedDestination):null;}catch{return null;}
}
