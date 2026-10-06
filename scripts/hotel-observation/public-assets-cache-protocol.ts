import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import type {HotelStaticCacheFile} from '../../packages/browser-extension/src/hotel/static-cache-protocol.js';
export type {HotelStaticCacheFile} from '../../packages/browser-extension/src/hotel/static-cache-protocol.js';

// Exact public URLs observed by the r3 catalog; no runtime URL input.
export const publicAssetsCacheUrls=Object.freeze([
 "https://www.hyatt.com/search/hotels/_next/static/chunks/app/%5Blang%5D/%5B...location%5D/page-3d56d989bb8db7ae.js",
 "https://www.hyatt.com/search/hotels/_next/static/chunks/app/%5Blang%5D/not-found-6f6517d6738b9745.js",
 "https://www.hyatt.com/search/hotels/_next/static/chunks/app/%5Blang%5D/error-8e0c577d7bcf57da.js",
 "https://www.hyatt.com/search/hotels/_next/static/chunks/app/%5Blang%5D/layout-52041b55f7f168f8.js",
 "https://www.hyatt.com/search/hotels/_next/static/chunks/app/%5Blang%5D/%5B...location%5D/layout-4983394f2bed3c29.js",
] as const);
export interface PublicAssetsCachePageResult {state:'ready'|'site-changed'|'timeout';files:HotelStaticCacheFile[]}
const fileLimit=1024*1024;
const scriptMimes=['application/javascript','text/javascript','application/ecmascript','text/ecmascript'];

// Independent decoder checks match the existing static-cache wire contract.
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
export function validPublicAssetsCacheFiles(value:unknown):value is HotelStaticCacheFile[] {
 if(!Array.isArray(value)||value.length!==publicAssetsCacheUrls.length)return false;
 let total=0;
 for(let i=0;i<publicAssetsCacheUrls.length;i++){
  const file:unknown=value[i];
  if(!exactKeys(file,['url','status','mime','bytes','body'])||file.url!==publicAssetsCacheUrls[i])return false;
  if(file.status==='cached'){
   if(typeof file.mime!=='string'||!scriptMimes.includes(file.mime)||!Number.isSafeInteger(file.bytes)||Number(file.bytes)<1||Number(file.bytes)>fileLimit||Number(file.bytes)>4*fileLimit-total||!validCachedBody(file.body,Number(file.bytes)))return false;
   total+=Number(file.bytes);
  }else if(!['unavailable','rejected','too-large'].includes(String(file.status))||typeof file.status!=='string'||file.mime!==null||file.bytes!==0||file.body!==null)return false;
 }
 return total<=4*fileLimit;
}
export function validPublicAssetsCachePage(value:unknown):value is PublicAssetsCachePageResult {
 if(!exactKeys(value,['state','files']))return false;
 return value.state==='ready'?validPublicAssetsCacheFiles(value.files):(value.state==='site-changed'||value.state==='timeout')&&Array.isArray(value.files)&&value.files.length===0;
}
