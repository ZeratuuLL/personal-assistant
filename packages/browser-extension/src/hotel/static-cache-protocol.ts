import {exactKeys} from '../protocol.js';
import {hotelFailures,type HotelBrowserFailure} from './protocol.js';

export const staticCacheAction='dev-read-hyatt-static-cache-v1';
export const staticCacheKind='hotel-static-cache-v1';
export const staticCacheLimit=6*1024*1024;
export const staticCacheUrls=[
 'https://www.hyatt.com/hds/static/elements/0.35.0/bellhop/p-ea042b0b.js',
 'https://www.hyatt.com/hds/static/elements/0.35.0/bellhop/p-1ba9bbbd.js',
 'https://www.hyatt.com/hds/static/elements/0.35.0/bellhop/p-d1242ae7.js',
 'https://www.hyatt.com/hds/static/elements/0.35.0/bellhop/p-b62a8650.js',
] as const;
const fileLimit=1024*1024;
const scriptMimes=['application/javascript','text/javascript','application/ecmascript','text/ecmascript'];
export interface HotelStaticCacheRequest {source:'hyatt';profile:string;action:typeof staticCacheAction}
export interface HotelStaticCacheFile {
 url:string;status:'cached'|'unavailable'|'rejected'|'too-large';mime:string|null;bytes:number;body:string|null;
}
export type HotelStaticCacheOutcome=HotelBrowserFailure|'ready'|'challenge'|'rate-limited';
export interface HotelStaticCacheResult {
 kind:typeof staticCacheKind;source:'hyatt';profile:string;context:'unverified-browser';
 observedAt:number;outcome:HotelStaticCacheOutcome;files:HotelStaticCacheFile[];
}
const validProfile=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9_-]{1,32}$/.test(value);
export function validStaticCacheRequest(value:unknown):value is HotelStaticCacheRequest {
 return exactKeys(value,['source','profile','action'])&&value.source==='hyatt'&&validProfile(value.profile)&&value.action===staticCacheAction;
}
function validCachedBody(body:unknown,bytes:number):body is string {
 if(typeof body!=='string'||body.length!==4*Math.ceil(bytes/3)||!(/^[A-Za-z0-9+/]*={0,2}$/).test(body))return false;
 try{
  const decoded=atob(body);
  if(decoded.length!==bytes||btoa(decoded)!==body)return false;
  const data=Uint8Array.from(decoded,character=>character.charCodeAt(0));
  new TextDecoder('utf-8',{fatal:true}).decode(data);
  return true;
 }catch{return false;}
}
export function validStaticCacheFiles(value:unknown):value is HotelStaticCacheFile[] {
 if(!Array.isArray(value)||value.length!==staticCacheUrls.length)return false;
 let total=0;
 for(let i=0;i<staticCacheUrls.length;i++){
  const file:unknown=value[i];
  if(!exactKeys(file,['url','status','mime','bytes','body'])||file.url!==staticCacheUrls[i])return false;
  if(file.status==='cached'){
   if(typeof file.mime!=='string'||!scriptMimes.includes(file.mime)||!Number.isSafeInteger(file.bytes)||Number(file.bytes)<1||Number(file.bytes)>fileLimit||!validCachedBody(file.body,Number(file.bytes)))return false;
   total+=Number(file.bytes);
  }else if(!['unavailable','rejected','too-large'].includes(String(file.status))||typeof file.status!=='string'||file.mime!==null||file.bytes!==0||file.body!==null)return false;
 }
 return total<=4*fileLimit;
}
export function validStaticCacheResult(value:unknown):value is HotelStaticCacheResult {
 if(!exactKeys(value,['kind','source','profile','context','observedAt','outcome','files'])||value.kind!==staticCacheKind||value.source!=='hyatt'||!validProfile(value.profile)||value.context!=='unverified-browser'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||typeof value.outcome!=='string'||![...hotelFailures,'ready','challenge','rate-limited'].includes(value.outcome as HotelStaticCacheOutcome))return false;
 if(value.outcome==='ready'?!validStaticCacheFiles(value.files):!Array.isArray(value.files)||value.files.length!==0)return false;
 try{return new TextEncoder().encode(JSON.stringify(value)).byteLength<=staticCacheLimit;}catch{return false;}
}
export function staticCacheMatchesRequest(result:unknown,request:HotelStaticCacheRequest):result is HotelStaticCacheResult {
 return validStaticCacheRequest(request)&&validStaticCacheResult(result)&&result.source===request.source&&result.profile===request.profile;
}
export function emptyStaticCache(request:HotelStaticCacheRequest,outcome:HotelStaticCacheOutcome):HotelStaticCacheResult {
 return {kind:staticCacheKind,source:request.source,profile:request.profile,context:'unverified-browser',observedAt:Date.now(),outcome,files:[]};
}
