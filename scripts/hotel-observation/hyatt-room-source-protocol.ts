import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import type {HyattPublicQuery} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import type {HotelStaticCacheFile} from '../../packages/browser-extension/src/hotel/static-cache-protocol.js';
import {hyattRoomSurfaceQuery,hyattRoomSurfaceUrl,validHyattRoomSurfaceQuery} from './hyatt-room-surface-protocol.js';

export const hyattRoomSourceQuery=hyattRoomSurfaceQuery;
export const hyattRoomSourceUrl=hyattRoomSurfaceUrl;
export const hyattRoomSourceAssetUrl='https://www.hyatt.com/shop/abs_assets/main.a1a2f590.js';
export const hyattRoomSourceUrls=Object.freeze([hyattRoomSourceAssetUrl]);
export const hyattRoomSourceLimits=Object.freeze({fileLimit:8388608,totalLimit:8388608,fileTimeoutMs:20000});
export const hyattRoomSourceResultLimit=12*1024*1024-512;
export interface HyattRoomSourceRequest {source:'hyatt';profile:string;query:HyattPublicQuery;nonce:string}
export type HyattRoomSourceOutcome='captured'|'unavailable'|'rejected'|'too-large'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type HyattRoomSourceStage='initialize'|'navigation'|'settle'|'cache'|'cleanup'|'complete';
export interface HyattRoomSourcePageResult {state:'ready'|'site-changed'|'timeout';files:HotelStaticCacheFile[]}
export interface HyattRoomSourceResult {
 kind:'hyatt-room-source-v1';source:'hyatt';profile:string;outcome:HyattRoomSourceOutcome;stage:HyattRoomSourceStage;elapsedMs:number;
 propertyVerification:'unverified';queryVerification:'unverified';priceVerification:'unverified';childOccupancyVerification:'unverified';
 files:HotelStaticCacheFile[];cleanupComplete:boolean;
}
export function validHyattRoomSourceRequest(value:unknown):value is HyattRoomSourceRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validHyattRoomSurfaceQuery(value.query)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
// Independent wire decoding: canonical base64, exact byte count and fatal UTF8.
function validBody(body:unknown,bytes:number):body is string {
 if(typeof body!=='string'||body.length!==4*Math.ceil(bytes/3)||!/^[A-Za-z0-9+/]*={0,2}$/.test(body))return false;
 try{const decoded=atob(body);if(decoded.length!==bytes||btoa(decoded)!==body)return false;new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(decoded,c=>c.charCodeAt(0)));return true;}catch{return false;}
}
export function validHyattRoomSourceFiles(value:unknown):value is HotelStaticCacheFile[] {
 if(!Array.isArray(value)||value.length!==1)return false;const file:unknown=value[0];
 if(!exactKeys(file,['url','status','mime','bytes','body'])||file.url!==hyattRoomSourceAssetUrl)return false;
 if(file.status==='cached')return typeof file.mime==='string'&&['application/javascript','text/javascript','application/ecmascript','text/ecmascript'].includes(file.mime)&&Number.isSafeInteger(file.bytes)&&Number(file.bytes)>0&&Number(file.bytes)<=hyattRoomSourceLimits.fileLimit&&validBody(file.body,Number(file.bytes));
 return typeof file.status==='string'&&['unavailable','rejected','too-large'].includes(file.status)&&file.mime===null&&file.bytes===0&&file.body===null;
}
export function validHyattRoomSourcePage(value:unknown):value is HyattRoomSourcePageResult {
 return exactKeys(value,['state','files'])&&(value.state==='ready'?validHyattRoomSourceFiles(value.files):(value.state==='site-changed'||value.state==='timeout')&&Array.isArray(value.files)&&value.files.length===0);
}
export function validHyattRoomSourceResult(value:unknown,request:{source:'hyatt';profile:string}):value is HyattRoomSourceResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','propertyVerification','queryVerification','priceVerification','childOccupancyVerification','files','cleanupComplete'])||value.kind!=='hyatt-room-source-v1'||value.source!=='hyatt'||value.source!==request.source||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||typeof value.outcome!=='string'||!['captured','unavailable','rejected','too-large','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'].includes(value.outcome)||typeof value.stage!=='string'||!['initialize','navigation','settle','cache','cleanup','complete'].includes(value.stage)||!Number.isSafeInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>70000||typeof value.cleanupComplete!=='boolean'||!Array.isArray(value.files))return false;
 if(['propertyVerification','queryVerification','priceVerification','childOccupancyVerification'].some(key=>value[key]!=='unverified'))return false;
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 if(['captured','unavailable','rejected','too-large'].includes(value.outcome)){
  if(!value.cleanupComplete||value.stage!=='complete'||!validHyattRoomSourceFiles(value.files)||value.files[0]!.status!==(value.outcome==='captured'?'cached':value.outcome))return false;
 }else if(value.stage==='complete'||value.files.length!==0)return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=hyattRoomSourceResultLimit;
}
