import type {PublicAssetEntry,PublicAssetInitiator,PublicAssetsPageResult} from './public-assets-protocol.js';

// Serialized alone in ISOLATED. Only resource metadata and browser-reflected script src URLs.
export function publicAssetsPage(href:string):PublicAssetsPageResult {
 const original=document,empty=():PublicAssetsPageResult=>({state:'context-changed',entries:[],resourceEntryCount:0,excludedEntryCount:0,truncated:false});
 const current=()=>typeof href==='string'&&document===original&&location.origin==='https://www.hyatt.com'&&location.href===href&&['interactive','complete'].includes(document.readyState);
 // Keep this predicate identical to validPublicAssetUrl; imports cannot survive serialization.
 const eligible=(value:unknown):value is string=>{if(typeof value!=='string'||value.length>512||(!/^https:\/\/www\.hyatt\.com\/[A-Za-z0-9._~/-]+\.(?:js|mjs)$/.test(value)&&!/^https:\/\/www\.hyatt\.com\/search\/hotels\/_next\/static\/chunks\/(?:[A-Za-z0-9._~/\[\]()@-]|%(?:5[BbDd]|28|29|40))+\.(?:js|mjs)$/.test(value)))return false;try{const url=new URL(value);return url.origin==='https://www.hyatt.com'&&value===url.origin+url.pathname&&!/account|auth|login|member|profile|reservation|booking|payment|checkout|session|token|admin|private/i.test(url.pathname);}catch{return false;}};
 const size=(value:unknown):number|null=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=16*1024*1024?value:null;
 const rank=(value:PublicAssetInitiator)=>value==='script'?3:value==='fetch'?2:value==='other'?1:0;
 try{
  if(!current())return empty();
  const resources=performance.getEntriesByType('resource'),scripts=document.scripts,resourceEntryCount=Math.min(65535,resources.length),entries=new Map<string,PublicAssetEntry>();
  let excludedEntryCount=0,truncated=resources.length>512||scripts.length>128;
  const add=(url:unknown,provenance:'resource'|'script',initiatorType:PublicAssetInitiator,encodedBodySize:number|null,decodedBodySize:number|null)=>{
   if(!eligible(url)){excludedEntryCount++;return;}
   const prior=entries.get(url);if(!prior){entries.set(url,{url,provenance,initiatorType,encodedBodySize,decodedBodySize});return;}
   if(prior.provenance!==provenance)prior.provenance='both';if(rank(initiatorType)>rank(prior.initiatorType))prior.initiatorType=initiatorType;
   if(encodedBodySize!==null)prior.encodedBodySize=Math.max(prior.encodedBodySize??0,encodedBodySize);if(decodedBodySize!==null)prior.decodedBodySize=Math.max(prior.decodedBodySize??0,decodedBodySize);
  };
  for(let index=0;index<Math.min(512,resources.length);index++){
   const resource=resources[index] as PerformanceResourceTiming;
   const initiator=resource.initiatorType,type:PublicAssetInitiator=initiator==='script'?'script':initiator==='fetch'?'fetch':typeof initiator==='string'&&initiator.length>0?'other':'unknown';
   add(resource.name,'resource',type,size(resource.encodedBodySize),size(resource.decodedBodySize));
  }
  for(let index=0;index<Math.min(128,scripts.length);index++)add(scripts[index]!.src,'script','unknown',null,null);
  const ordered=[...entries.values()].sort((a,b)=>Number(b.initiatorType==='script')-Number(a.initiatorType==='script')||(b.encodedBodySize??0)-(a.encodedBodySize??0)||(a.url<b.url?-1:a.url>b.url?1:0));
  const selected:PublicAssetEntry[]=[];let characters=0;
  for(const entry of ordered){if(selected.length===40||characters+entry.url.length>12000){truncated=true;break;}selected.push(entry);characters+=entry.url.length;}
  return current()?{state:'ready',entries:selected,resourceEntryCount,excludedEntryCount:Math.min(65535,excludedEntryCount),truncated}:empty();
 }catch{return empty();}
}
