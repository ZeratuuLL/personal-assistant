import type {PublicAssetEntry,PublicAssetInitiator} from './public-assets-protocol.js';
import type {MarriottResultsCatalogPageResult} from './marriott-results-catalog-protocol.js';

// Serialized alone in ISOLATED; only public asset metadata and structural markers.
export function marriottResultsCatalogPage(href:string):MarriottResultsCatalogPageResult {
 function marriottPublicPriceUrlsEquivalent(expected:unknown,current:unknown):boolean {
  const parse=(value:unknown)=>{
   if(typeof value!=='string'||value.length===0||value.length>8192||/[\x00-\x20\x7f]/.test(value))return null;
   const fragment=value.indexOf('#');if(fragment!==-1&&value.slice(fragment)!=='#/0/')return null;
   try{
    decodeURIComponent(value);const url=new URL(value);
    if(url.origin!=='https://www.marriott.com'||url.pathname!=='/search/findHotels.mi'||url.username||url.password||url.hash!==(fragment===-1?'':'#/0/'))return null;
    const query=new Map<string,string[]>();let entries=0;
    for(const [key,value] of url.searchParams){if(++entries>128)return null;const values=query.get(key)??[];values.push(value);query.set(key,values);}
    for(const [key,value] of [['deviceType','desktop-web'],['view','list']] as const){
     const values=query.get(key);if(values&&(values.length!==1||values[0]!==value))return null;query.delete(key);
    }
    return query;
   }catch{return null;}
  };
  const before=parse(expected),after=parse(current);if(!before||!after||before.size!==after.size)return false;
  for(const [key,values] of before){const other=after.get(key);if(!other||values.length!==other.length||values.some((value,index)=>value!==other[index]))return false;}
  return true;
 }
 const original=document;
 const empty=():MarriottResultsCatalogPageResult=>({state:'context-changed',entries:[],resourceEntryCount:0,excludedEntryCount:0,truncated:false,readyState:null,observedAt:null,scriptCounts:{inline:0,external:0,json:0,nextData:0,flightPush:0,unexaminedInline:0},structure:{destinationControls:0,availabilityLinks:0},scanTruncated:{resources:false,scripts:false,links:false}});
 const current=()=>document===original&&['interactive','complete'].includes(document.readyState)&&marriottPublicPriceUrlsEquivalent(href,location.href);
 const eligible=(value:unknown):value is string=>{if(typeof value!=='string'||value.length>512||!/^https:\/\/www\.marriott\.com\/(?:[A-Za-z0-9._~/\[\]()@-]|%(?:5[BbDd]|28|29|40))+\.(?:js|mjs)$/.test(value))return false;try{const url=new URL(value);return url.origin==='https://www.marriott.com'&&value===url.origin+url.pathname&&!/account|auth|login|member|profile|reservation|booking|payment|checkout|session|token|admin|private/i.test(url.pathname);}catch{return false;}};
 const size=(value:unknown):number|null=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=16*1024*1024?value:null;
 const rank=(value:PublicAssetInitiator)=>value==='script'?3:value==='fetch'?2:value==='other'?1:0;
 try{
  if(!current())return empty();
  const resources=performance.getEntriesByType('resource'),scripts=document.scripts,links=document.querySelectorAll('a[href]'),entries=new Map<string,PublicAssetEntry>();
  const result:MarriottResultsCatalogPageResult={...empty(),state:'ready',readyState:document.readyState as 'interactive'|'complete',observedAt:Date.now(),resourceEntryCount:Math.min(65535,resources.length),scanTruncated:{resources:resources.length>512,scripts:scripts.length>128,links:links.length>512}};
  result.truncated=Object.values(result.scanTruncated).some(Boolean);
  const add=(url:unknown,provenance:'resource'|'script',initiatorType:PublicAssetInitiator,encodedBodySize:number|null,decodedBodySize:number|null)=>{
   if(!eligible(url)){result.excludedEntryCount++;return;}
   const prior=entries.get(url);if(!prior){entries.set(url,{url,provenance,initiatorType,encodedBodySize,decodedBodySize});return;}
   if(prior.provenance!==provenance)prior.provenance='both';if(rank(initiatorType)>rank(prior.initiatorType))prior.initiatorType=initiatorType;
   if(encodedBodySize!==null)prior.encodedBodySize=Math.max(prior.encodedBodySize??0,encodedBodySize);if(decodedBodySize!==null)prior.decodedBodySize=Math.max(prior.decodedBodySize??0,decodedBodySize);
  };
  for(let index=0;index<Math.min(512,resources.length);index++){
   const resource=resources[index] as PerformanceResourceTiming,initiator=resource.initiatorType,type:PublicAssetInitiator=initiator==='script'?'script':initiator==='fetch'?'fetch':typeof initiator==='string'&&initiator.length>0?'other':'unknown';
   add(resource.name,'resource',type,size(resource.encodedBodySize),size(resource.decodedBodySize));
  }
  for(let index=0;index<Math.min(128,scripts.length);index++){
   const script=scripts[index]!;add(script.src,'script','unknown',null,null);
   if(script.hasAttribute('src')){result.scriptCounts.external++;continue;}result.scriptCounts.inline++;
   if(script.type.trim().toLowerCase()==='application/json'){result.scriptCounts.json++;if(script.id==='__NEXT_DATA__')result.scriptCounts.nextData++;}
   if(script.childNodes.length!==1||script.firstChild?.nodeType!==3){result.scriptCounts.unexaminedInline++;continue;}
   const prefix=(script.firstChild.nodeValue??'').slice(0,160);
   if(/^\s*(?:self\.__next_f\.push\(|\(self\.__next_f=self\.__next_f\|\|\[\]\)\.push\()/.test(prefix))result.scriptCounts.flightPush++;
  }
  result.structure.destinationControls=Math.min(2,document.querySelectorAll('[id="search-destination"]').length);
  for(let index=0;index<Math.min(512,links.length);index++){try{const url=new URL((links[index] as HTMLAnchorElement).href);if(url.origin==='https://www.marriott.com'&&!url.username&&!url.password&&url.pathname==='/search/availabilityCalendar.mi')result.structure.availabilityLinks++;}catch{}}
  const ordered=[...entries.values()].sort((a,b)=>Number(b.initiatorType==='script')-Number(a.initiatorType==='script')||(b.encodedBodySize??0)-(a.encodedBodySize??0)||(a.url<b.url?-1:a.url>b.url?1:0));let characters=0;
  for(const entry of ordered){if(result.entries.length===40||characters+entry.url.length>12000){result.truncated=true;break;}result.entries.push(entry);characters+=entry.url.length;}
  if(!current())return empty();result.readyState=document.readyState as 'interactive'|'complete';return result;
 }catch{return empty();}
}
