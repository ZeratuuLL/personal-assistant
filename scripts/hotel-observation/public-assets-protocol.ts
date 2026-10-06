import {exactKeys} from '../../packages/browser-extension/src/protocol.js';

export type PublicAssetProvenance='resource'|'script'|'both';
export type PublicAssetInitiator='script'|'fetch'|'other'|'unknown';
export interface PublicAssetEntry {url:string;provenance:PublicAssetProvenance;initiatorType:PublicAssetInitiator;encodedBodySize:number|null;decodedBodySize:number|null}
export interface PublicAssetsPageResult {state:'ready'|'context-changed';entries:PublicAssetEntry[];resourceEntryCount:number;excludedEntryCount:number;truncated:boolean}

export function validPublicAssetUrl(value:unknown):value is string {
 if(typeof value!=='string'||value.length>512||(!/^https:\/\/www\.hyatt\.com\/[A-Za-z0-9._~/-]+\.(?:js|mjs)$/.test(value)&&!/^https:\/\/www\.hyatt\.com\/search\/hotels\/_next\/static\/chunks\/(?:[A-Za-z0-9._~/\[\]()@-]|%(?:5[BbDd]|28|29|40))+\.(?:js|mjs)$/.test(value)))return false;
 try{const url=new URL(value);return url.origin==='https://www.hyatt.com'&&value===url.origin+url.pathname&&!/account|auth|login|member|profile|reservation|booking|payment|checkout|session|token|admin|private/i.test(url.pathname);}catch{return false;}
}
const size=(value:unknown)=>value===null||typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=16*1024*1024;
const count=(value:unknown):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=65535;
export function validPublicAssetEntry(value:unknown):value is PublicAssetEntry {
 if(!exactKeys(value,['url','provenance','initiatorType','encodedBodySize','decodedBodySize'])||!validPublicAssetUrl(value.url)||!['resource','script','both'].includes(value.provenance as string)||!['script','fetch','other','unknown'].includes(value.initiatorType as string)||!size(value.encodedBodySize)||!size(value.decodedBodySize))return false;
 return value.provenance!=='script'||value.initiatorType==='unknown'&&value.encodedBodySize===null&&value.decodedBodySize===null;
}
export function comparePublicAssets(a:PublicAssetEntry,b:PublicAssetEntry):number {
 return Number(b.initiatorType==='script')-Number(a.initiatorType==='script')||(b.encodedBodySize??0)-(a.encodedBodySize??0)||(a.url<b.url?-1:a.url>b.url?1:0);
}
export function validPublicAssetsPage(value:unknown):value is PublicAssetsPageResult {
 if(!exactKeys(value,['state','entries','resourceEntryCount','excludedEntryCount','truncated'])||!['ready','context-changed'].includes(value.state as string)||!Array.isArray(value.entries)||value.entries.length>40||!count(value.resourceEntryCount)||!count(value.excludedEntryCount)||typeof value.truncated!=='boolean')return false;
 if(value.state==='context-changed')return value.entries.length===0&&value.resourceEntryCount===0&&value.excludedEntryCount===0&&!value.truncated;
 let previous:PublicAssetEntry|undefined,characters=0,resources=0;const seen=new Set<string>();
 for(const entry of value.entries){if(!validPublicAssetEntry(entry)||seen.has(entry.url)||previous&&comparePublicAssets(previous,entry)>0)return false;seen.add(entry.url);characters+=entry.url.length;resources+=Number(entry.provenance!=='script');previous=entry;}
 return characters<=12000&&resources<=Math.min(512,value.resourceEntryCount)&&value.excludedEntryCount<=Math.min(512,value.resourceEntryCount)+128&&(value.resourceEntryCount<=512||value.truncated);
}
