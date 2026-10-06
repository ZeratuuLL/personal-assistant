import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../packages/browser-extension/src/account-protocol.js';
import type {HotelStaticCacheFile} from '../../packages/browser-extension/src/hotel/static-cache-protocol.js';

export interface IhgPublicAssetEntry {url:string;provenance:'resource'|'script'|'both';initiatorType:'script'|'fetch'|'other'|'unknown';encodedBodySize:number|null;decodedBodySize:number|null}
export interface IhgPublicAssetCatalog {entries:IhgPublicAssetEntry[];resourceEntryCount:number;excludedEntryCount:number;truncated:boolean}
export interface IhgPublicAssetsCacheRequest {source:'ihg';profile:string;nonce:string;expected:AccountProof}
export type IhgPublicAssetsCacheOutcome='captured'|'signed-out'|'identity-mismatch'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type IhgPublicAssetsCacheStage='initialize'|'account'|'settle'|'catalog'|'cache'|'cleanup'|'complete';
export interface IhgPublicAssetsCacheResult {kind:'hotel-ihg-public-assets-cache-v1';source:'ihg';profile:string;outcome:IhgPublicAssetsCacheOutcome;stage:IhgPublicAssetsCacheStage;elapsedMs:number;accountState:'authenticated'|'signed-out'|null;catalog:IhgPublicAssetCatalog|null;files:HotelStaticCacheFile[];cleanupComplete:boolean}

const outcomes:IhgPublicAssetsCacheOutcome[]=['captured','signed-out','identity-mismatch','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:IhgPublicAssetsCacheStage[]=['initialize','account','settle','catalog','cache','cleanup','complete'];
const scriptMimes=['application/javascript','text/javascript','application/ecmascript','text/ecmascript','application/x-javascript'];
const count=(value:unknown,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max;
const size=(value:unknown):value is number|null=>value===null||count(value,16*1024*1024);

export function validIhgPublicAssetUrl(value:unknown):value is string {
 if(typeof value!=='string'||value.length>512||!/^https:\/\/www\.ihg\.com\/[A-Za-z0-9._~!$&'()*+,;=:@/-]+\.(?:js|mjs)$/.test(value))return false;
 try{const url=new URL(value);return url.origin==='https://www.ihg.com'&&value===url.origin+url.pathname&&!/(?:^|[-_/.])(account|auth|login|member|profile|reservation|booking|payment|checkout|session|token|admin|private)(?:[-_/.]|$)/i.test(url.pathname);}catch{return false;}
}
export function compareIhgPublicAssets(a:IhgPublicAssetEntry,b:IhgPublicAssetEntry):number {return Number(b.initiatorType==='script')-Number(a.initiatorType==='script')||(b.encodedBodySize??0)-(a.encodedBodySize??0)||(a.url<b.url?-1:a.url>b.url?1:0);}
export function validIhgPublicAssetCatalog(value:unknown):value is IhgPublicAssetCatalog {
 if(!exactKeys(value,['entries','resourceEntryCount','excludedEntryCount','truncated'])||!Array.isArray(value.entries)||value.entries.length>24||!count(value.resourceEntryCount,65535)||!count(value.excludedEntryCount,65535)||typeof value.truncated!=='boolean')return false;
 let previous:IhgPublicAssetEntry|undefined,characters=0;const seen=new Set<string>();
 for(const raw of value.entries){if(!exactKeys(raw,['url','provenance','initiatorType','encodedBodySize','decodedBodySize']))return false;const entry=raw as IhgPublicAssetEntry;if(!validIhgPublicAssetUrl(entry.url)||!['resource','script','both'].includes(entry.provenance)||!['script','fetch','other','unknown'].includes(entry.initiatorType)||!size(entry.encodedBodySize)||!size(entry.decodedBodySize)||entry.provenance==='script'&&(entry.initiatorType!=='unknown'||entry.encodedBodySize!==null||entry.decodedBodySize!==null)||seen.has(entry.url)||previous&&compareIhgPublicAssets(previous,entry)>0)return false;seen.add(entry.url);characters+=entry.url.length;previous=entry;}
 return characters<=10000;
}
function validBody(body:unknown,bytes:number):body is string {if(typeof body!=='string'||body.length!==4*Math.ceil(bytes/3)||!/^[A-Za-z0-9+/]*={0,2}$/.test(body))return false;try{const decoded=atob(body);if(decoded.length!==bytes||btoa(decoded)!==body)return false;new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(decoded,c=>c.charCodeAt(0)));return true;}catch{return false;}}
export function validIhgPublicAssetFiles(value:unknown,catalog:IhgPublicAssetCatalog):value is HotelStaticCacheFile[] {
 if(!Array.isArray(value)||value.length!==catalog.entries.length)return false;let total=0;
 for(let index=0;index<value.length;index++){const file:unknown=value[index],url=catalog.entries[index]!.url;if(!exactKeys(file,['url','status','mime','bytes','body'])||file.url!==url)return false;if(file.status==='cached'){if(typeof file.mime!=='string'||!scriptMimes.includes(file.mime)||!count(file.bytes,4*1024*1024)||file.bytes<1||file.bytes>4*1024*1024-total||!validBody(file.body,file.bytes))return false;total+=file.bytes;}else if(!['unavailable','rejected','too-large'].includes(String(file.status))||file.mime!==null||file.bytes!==0||file.body!==null)return false;}
 return total<=4*1024*1024;
}
export function validIhgPublicAssetsCacheRequest(value:unknown):value is IhgPublicAssetsCacheRequest {return exactKeys(value,['source','profile','nonce','expected'])&&value.source==='ihg'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce)&&validProof(value.expected);}
export function validIhgPublicAssetsCacheResult(value:unknown,request:Pick<IhgPublicAssetsCacheRequest,'source'|'profile'>):value is IhgPublicAssetsCacheResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','accountState','catalog','files','cleanupComplete']))return false;const result=value as IhgPublicAssetsCacheResult;
 if(result.kind!=='hotel-ihg-public-assets-cache-v1'||result.source!==request.source||result.profile!==request.profile||!outcomes.includes(result.outcome)||!stages.includes(result.stage)||!count(result.elapsedMs,60000)||!['authenticated','signed-out',null].includes(result.accountState)||typeof result.cleanupComplete!=='boolean'||result.catalog!==null&&!validIhgPublicAssetCatalog(result.catalog)||!Array.isArray(result.files))return false;
 if(result.outcome==='captured'){if(!result.cleanupComplete||result.stage!=='complete'||!result.accountState||!result.catalog||!validIhgPublicAssetFiles(result.files,result.catalog))return false;}else if(result.accountState!==null||result.files.length!==0||result.outcome!=='cleanup-failed'&&result.catalog!==null)return false;
 if(result.outcome==='cleanup-failed'?(result.cleanupComplete||result.stage!=='cleanup'):!result.cleanupComplete)return false;
 return new TextEncoder().encode(JSON.stringify(result)).byteLength<=6*1024*1024-512;
}
