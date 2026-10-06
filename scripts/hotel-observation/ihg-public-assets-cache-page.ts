import type {IhgPublicAssetCatalog,IhgPublicAssetEntry} from './ihg-public-assets-cache-protocol.js';

// Serialized alone into ISOLATED. It reads browser-created URL metadata only.
export function ihgPublicAssetsCatalogPage(href:string):{state:'ready'|'context-changed';catalog:IhgPublicAssetCatalog|null} {
 const original=document,empty=()=>({state:'context-changed' as const,catalog:null});
 const current=()=>document===original&&location.href===href&&location.origin==='https://www.ihg.com'&&['interactive','complete'].includes(document.readyState);
 const eligible=(value:unknown):value is string=>{if(typeof value!=='string'||value.length>512||!/^https:\/\/www\.ihg\.com\/[A-Za-z0-9._~!$&'()*+,;=:@/-]+\.(?:js|mjs)$/.test(value))return false;try{const url=new URL(value);return url.origin==='https://www.ihg.com'&&value===url.origin+url.pathname&&!/(?:^|[-_/.])(account|auth|login|member|profile|reservation|booking|payment|checkout|session|token|admin|private)(?:[-_/.]|$)/i.test(url.pathname);}catch{return false;}};
 const finite=(value:unknown):number|null=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=16*1024*1024?value:null;
 const rank=(value:IhgPublicAssetEntry['initiatorType'])=>value==='script'?3:value==='fetch'?2:value==='other'?1:0;
 try{
  if(!current())return empty();const resources=performance.getEntriesByType('resource'),scripts=document.scripts,entries=new Map<string,IhgPublicAssetEntry>();let excluded=0,truncated=resources.length>512||scripts.length>128;
  const add=(url:unknown,provenance:'resource'|'script',initiatorType:IhgPublicAssetEntry['initiatorType'],encodedBodySize:number|null,decodedBodySize:number|null)=>{if(!eligible(url)){excluded++;return;}const prior=entries.get(url);if(!prior){entries.set(url,{url,provenance,initiatorType,encodedBodySize,decodedBodySize});return;}if(prior.provenance!==provenance)prior.provenance='both';if(rank(initiatorType)>rank(prior.initiatorType))prior.initiatorType=initiatorType;if(encodedBodySize!==null)prior.encodedBodySize=Math.max(prior.encodedBodySize??0,encodedBodySize);if(decodedBodySize!==null)prior.decodedBodySize=Math.max(prior.decodedBodySize??0,decodedBodySize);};
  for(let index=0;index<Math.min(512,resources.length);index++){const row=resources[index] as PerformanceResourceTiming,type:IhgPublicAssetEntry['initiatorType']=row.initiatorType==='script'?'script':row.initiatorType==='fetch'?'fetch':row.initiatorType?'other':'unknown';add(row.name,'resource',type,finite(row.encodedBodySize),finite(row.decodedBodySize));}
  for(let index=0;index<Math.min(128,scripts.length);index++)add(scripts[index]!.src,'script','unknown',null,null);
  const ordered=[...entries.values()].sort((a,b)=>Number(b.initiatorType==='script')-Number(a.initiatorType==='script')||(b.encodedBodySize??0)-(a.encodedBodySize??0)||(a.url<b.url?-1:a.url>b.url?1:0)),selected:IhgPublicAssetEntry[]=[];let characters=0;
  for(const entry of ordered){if(selected.length===24||characters+entry.url.length>10000){truncated=true;break;}selected.push(entry);characters+=entry.url.length;}
  return current()?{state:'ready',catalog:{entries:selected,resourceEntryCount:Math.min(65535,resources.length),excludedEntryCount:Math.min(65535,excluded),truncated}}:empty();
 }catch{return empty();}
}
