import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {comparePublicAssets,type PublicAssetEntry} from './public-assets-protocol.js';
export type {PublicAssetEntry} from './public-assets-protocol.js';
export interface MarriottResultsCatalogPageResult {
 state:'ready'|'context-changed';entries:PublicAssetEntry[];resourceEntryCount:number;excludedEntryCount:number;truncated:boolean;
 readyState:'interactive'|'complete'|null;observedAt:number|null;
 scriptCounts:{inline:number;external:number;json:number;nextData:number;flightPush:number;unexaminedInline:number};
 structure:{destinationControls:number;availabilityLinks:number};scanTruncated:{resources:boolean;scripts:boolean;links:boolean};
}
export function validMarriottResultsAssetUrl(value:unknown):value is string {
 if(typeof value!=='string'||value.length>512||!/^https:\/\/www\.marriott\.com\/(?:[A-Za-z0-9._~/\[\]()@-]|%(?:5[BbDd]|28|29|40))+\.(?:js|mjs)$/.test(value))return false;
 try{const url=new URL(value);return url.origin==='https://www.marriott.com'&&value===url.origin+url.pathname&&!/account|auth|login|member|profile|reservation|booking|payment|checkout|session|token|admin|private/i.test(url.pathname);}catch{return false;}
}
const integer=(value:unknown,max:number):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=max;
const size=(value:unknown)=>value===null||integer(value,16*1024*1024);
function validEntry(value:unknown):value is PublicAssetEntry {
 if(!exactKeys(value,['url','provenance','initiatorType','encodedBodySize','decodedBodySize'])||!validMarriottResultsAssetUrl(value.url)||!['resource','script','both'].includes(value.provenance as string)||!['script','fetch','other','unknown'].includes(value.initiatorType as string)||!size(value.encodedBodySize)||!size(value.decodedBodySize))return false;
 return value.provenance!=='script'||value.initiatorType==='unknown'&&value.encodedBodySize===null&&value.decodedBodySize===null;
}
export function validMarriottResultsCatalogPage(value:unknown):value is MarriottResultsCatalogPageResult {
 if(!exactKeys(value,['state','entries','resourceEntryCount','excludedEntryCount','truncated','readyState','observedAt','scriptCounts','structure','scanTruncated'])||!['ready','context-changed'].includes(value.state as string)||!Array.isArray(value.entries)||value.entries.length>40||!integer(value.resourceEntryCount,65535)||!integer(value.excludedEntryCount,640)||typeof value.truncated!=='boolean')return false;
 const scripts=value.scriptCounts,structure=value.structure,scan=value.scanTruncated;
 if(!exactKeys(scripts,['inline','external','json','nextData','flightPush','unexaminedInline'])||Object.values(scripts).some(count=>!integer(count,128))||!exactKeys(structure,['destinationControls','availabilityLinks'])||!integer(structure.destinationControls,2)||!integer(structure.availabilityLinks,512)||!exactKeys(scan,['resources','scripts','links'])||Object.values(scan).some(flag=>typeof flag!=='boolean'))return false;
 if(value.state==='context-changed')return value.entries.length===0&&value.resourceEntryCount===0&&value.excludedEntryCount===0&&!value.truncated&&value.readyState===null&&value.observedAt===null&&Object.values(scripts).every(count=>count===0)&&Object.values(structure).every(count=>count===0)&&Object.values(scan).every(flag=>flag===false);
 if(!['interactive','complete'].includes(value.readyState as string)||!integer(value.observedAt,Number.MAX_SAFE_INTEGER)||value.observedAt===0)return false;
 const scriptCount=Number(scripts.inline)+Number(scripts.external);
 if(scriptCount>128||Number(scripts.json)>Number(scripts.inline)||Number(scripts.nextData)>Number(scripts.json)||Number(scripts.unexaminedInline)>Number(scripts.inline)||Number(scripts.flightPush)>Number(scripts.inline)-Number(scripts.unexaminedInline)||scan.scripts&&scriptCount!==128||scan.resources!==(value.resourceEntryCount>512)||Object.values(scan).some(Boolean)&&!value.truncated)return false;
 let previous:PublicAssetEntry|undefined,characters=0,resources=0;const seen=new Set<string>();
 for(const entry of value.entries){if(!validEntry(entry)||seen.has(entry.url)||previous&&comparePublicAssets(previous,entry)>0)return false;seen.add(entry.url);characters+=entry.url.length;resources+=Number(entry.provenance!=='script');previous=entry;}
 return characters<=12000&&resources<=Math.min(512,value.resourceEntryCount)&&value.excludedEntryCount<=Math.min(512,value.resourceEntryCount)+scriptCount;
}
