import {exactKeys} from '../protocol.js';
import {hotelFailures,type HotelBrowserFailure} from './protocol.js';

export const staticCacheAction='dev-read-hyatt-static-cache-v3';
export const staticCacheKind='hotel-static-cache-v1';
export const staticCacheLimit=6*1024*1024;
// Public profile assets observed by the v11 account-overview probe.
export const staticCacheUrls=[
 'https://www.hyatt.com/profile/_next/static/chunks/6213-61e8a08053418573.js',
 'https://www.hyatt.com/profile/_next/static/chunks/4303-69970ac46c60b32c.js',
 'https://www.hyatt.com/profile/_next/static/chunks/5576-3c5ba6db67f47be6.js',
 'https://www.hyatt.com/profile/_next/static/chunks/4509-5b5bd51d38c02027.js',
] as const;
export const marriottStaticCacheAction='dev-read-marriott-static-cache-v1';
export const marriottStaticCacheVersion=2;
const marriottPrefix='https://www.marriott.com/mi-assets/mi-static/mi-homepage-renderer/web-rel-26.9.2-090820261900/_next/static/';
export const marriottStaticCacheUrls=[
 'h8UyYJ0AOZwxbvoagmVqB/_buildManifest.js',
 'chunks/25304.2297d894c299564d.js',
 'chunks/9502.68118f0803a2f065.js',
 'chunks/14561.fee5e7b16b744615.js',
 'chunks/28371.ed61c34bb0b31b8e.js',
 'chunks/1690.fdb683f23c0d4087.js',
 'chunks/88287.73ff385b6ac8ec55.js',
 'chunks/70160.a50c4230773b9375.js',
 'chunks/39659.69dee648a5370136.js',
 'chunks/43712.57013fda949c8cf0.js',
 'chunks/67844.561235a51af0f181.js',
 'chunks/13395.6b6ba6e20362facd.js',
 'chunks/24216.e2e3c4ac24224074.js',
 'chunks/79817.3ed8f5f633de2477.js',
 'chunks/70434.b3e02e9fe7c1ce4f.js',
 'chunks/58273.1fa6b8b1d81dac37.js',
 'chunks/65279.dd2538414e7b402d.js',
 'chunks/webpack-3bb41896a7cfdd6e.js',
 'chunks/main-0e32ae2bad31dd73.js',
 'chunks/69ea16bc-69275134c89eb3ee.js',
 'chunks/db9fdea0-e729a59f8b9d38dd.js',
 'chunks/pages/_app-b9e84f55cac5c6ce.js',
].map(path=>marriottPrefix+path);
export type HotelStaticCacheSource='hyatt'|'marriott';
// Source-owned constants are the sole source of serialized page arguments.
export const staticCacheConfigurations={
 hyatt:{action:staticCacheAction,origin:'https://www.hyatt.com',urls:staticCacheUrls,pageTimeoutMs:null},
 marriott:{action:marriottStaticCacheAction,origin:'https://www.marriott.com',urls:marriottStaticCacheUrls,pageTimeoutMs:30000},
} as const;
const validSource=(value:unknown):value is HotelStaticCacheSource=>value==='hyatt'||value==='marriott';
const fileLimit=1024*1024;
const scriptMimes=['application/javascript','text/javascript','application/ecmascript','text/ecmascript','application/x-javascript'];
export type HotelStaticCacheRequest={profile:string}&({source:'hyatt';action:typeof staticCacheAction}|{source:'marriott';action:typeof marriottStaticCacheAction});
export interface HotelStaticCacheFile {
 url:string;status:'cached'|'unavailable'|'rejected'|'too-large';mime:string|null;bytes:number;body:string|null;
}
export type HotelStaticCacheOutcome=HotelBrowserFailure|'ready'|'challenge'|'rate-limited';
export interface HotelStaticCacheResult {
 kind:typeof staticCacheKind;source:HotelStaticCacheSource;profile:string;context:'unverified-browser';
 observedAt:number;outcome:HotelStaticCacheOutcome;files:HotelStaticCacheFile[];
}
const validProfile=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9_-]{1,32}$/.test(value);
export function validStaticCacheRequest(value:unknown):value is HotelStaticCacheRequest {
 return exactKeys(value,['source','profile','action'])&&validSource(value.source)&&validProfile(value.profile)&&value.action===staticCacheConfigurations[value.source].action;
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
export function validStaticCacheFiles(value:unknown,source:HotelStaticCacheSource='hyatt'):value is HotelStaticCacheFile[] {
 if(!validSource(source))return false;
 const urls=staticCacheConfigurations[source].urls;
 if(!Array.isArray(value)||value.length!==urls.length)return false;
 let total=0;
 for(let i=0;i<urls.length;i++){
  const file:unknown=value[i];
  if(!exactKeys(file,['url','status','mime','bytes','body'])||file.url!==urls[i])return false;
  if(file.status==='cached'){
   if(typeof file.mime!=='string'||!scriptMimes.includes(file.mime)||!Number.isSafeInteger(file.bytes)||Number(file.bytes)<1||Number(file.bytes)>fileLimit||Number(file.bytes)>4*fileLimit-total||!validCachedBody(file.body,Number(file.bytes)))return false;
   total+=Number(file.bytes);
  }else if(!['unavailable','rejected','too-large'].includes(String(file.status))||typeof file.status!=='string'||file.mime!==null||file.bytes!==0||file.body!==null)return false;
 }
 return total<=4*fileLimit;
}
export function validStaticCacheResult(value:unknown):value is HotelStaticCacheResult {
 if(!exactKeys(value,['kind','source','profile','context','observedAt','outcome','files'])||value.kind!==staticCacheKind||!validSource(value.source)||!validProfile(value.profile)||value.context!=='unverified-browser'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||typeof value.outcome!=='string'||![...hotelFailures,'ready','challenge','rate-limited'].includes(value.outcome as HotelStaticCacheOutcome))return false;
 if(value.outcome==='ready'?!validStaticCacheFiles(value.files,value.source):!Array.isArray(value.files)||value.files.length!==0)return false;
 try{return new TextEncoder().encode(JSON.stringify(value)).byteLength<=staticCacheLimit;}catch{return false;}
}
export function staticCacheMatchesRequest(result:unknown,request:HotelStaticCacheRequest):result is HotelStaticCacheResult {
 return validStaticCacheRequest(request)&&validStaticCacheResult(result)&&result.source===request.source&&result.profile===request.profile;
}
export function emptyStaticCache(request:HotelStaticCacheRequest,outcome:HotelStaticCacheOutcome):HotelStaticCacheResult {
 return {kind:staticCacheKind,source:request.source,profile:request.profile,context:'unverified-browser',observedAt:Date.now(),outcome,files:[]};
}
