import type {HyattOverviewResources,HyattOverviewTag,HyattOverviewRequest,HyattOverviewNavigation} from './hyatt-bootstrap-protocol.js';

// Developer-only (v10), serialized alone into the owned, pinned account-overview
// document once, after the readiness timeline (v17: also once into the pinned
// `login-route` traditional-login document). It reads only custom-element tag
// names and state, `script[src]`, the page's resource-timing entries and (v16)
// finite fields of its one navigation-timing entry. It never
// makes a request, reads a body, header, text, ID or other attribute, clicks,
// focuses or touches storage. Script URLs are reduced to safe same-origin asset
// paths or a cross-origin hostname; request URLs only to a fixed keyword class.
// null means the pin was lost.
export function hyattOverviewResourcesPage(href:string):HyattOverviewResources|null {
 try{return read();}catch{return null;}
 function read():HyattOverviewResources|null {
 if(location.origin!=='https://www.hyatt.com'||location.href!==href)return null;
 const bucket=(value:number)=>value===0?'none' as const:value<10?'1-9' as const:value<100?'10-99' as const:value<1000?'100-999' as const:'1000+' as const;
 const limits={tags:12,scripts:32,hosts:8,requests:24,bytes:6144,entries:2000};
 // Custom elements over open roots, with the same traversal bound as the
 // structure reader.
 const roots:(Document|ShadowRoot)[]=[document];let nodes=0,limited=false;
 const tags=new Map<string,{count:number;undefined:number;openRoot:number}>();let invalidNames=0;
 walk:for(let index=0;index<roots.length;index++){
  if(roots.length>128){limited=true;break;}
  for(const element of roots[index]!.querySelectorAll('*')){
   if(++nodes>24000){limited=true;break walk;}
   if(element.shadowRoot)roots.push(element.shadowRoot);
   const name=element.localName;if(!name.includes('-'))continue;
   if(name.length>48||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(name)){invalidNames++;continue;}
   let pending=false;try{pending=element.matches(':not(:defined)');}catch{}
   const entry=tags.get(name)??{count:0,undefined:0,openRoot:0};entry.count++;if(pending)entry.undefined++;if(element.shadowRoot)entry.openRoot++;tags.set(name,entry);
  }
 }
 // Undefined tags first (the likely failure), then by name.
 const sortedTags=[...tags.entries()].sort(([a,x],[b,y])=>(y.undefined>0?1:0)-(x.undefined>0?1:0)||(a<b?-1:a>b?1:0));
 const tagRows:HyattOverviewTag[]=sortedTags.slice(0,limits.tags).map(([name,entry])=>({name,count:bucket(entry.count),undefined:bucket(entry.undefined),openRoot:bucket(entry.openRoot)}));
 // Script URLs from `src` attributes and script resource entries.
 const directory=/^(?:[A-Za-z][A-Za-z_-]*|\d+(?:\.\d+){0,3})$/,file=/^[A-Za-z0-9._-]+\.m?js$/;
 // v11 public Next.js static assets: exact prefixes, matched-bracket dynamic
 // segments or route groups only; see `hyattNextScriptPath`.
 const nextDirectory=/^(?:[A-Za-z0-9_-]{1,64}|%5[Bb](?:\.\.\.)?[A-Za-z0-9_-]{1,32}%5[Dd]|%5[Bb]%5[Bb]\.\.\.[A-Za-z0-9_-]{1,32}%5[Dd]%5[Dd]|\([A-Za-z0-9_-]{1,32}\))$/;
 const nextFile=/^(?:%5[Bb](?:\.\.\.)?[A-Za-z0-9_-]{1,32}%5[Dd]|%5[Bb]%5[Bb]\.\.\.[A-Za-z0-9_-]{1,32}%5[Dd]%5[Dd])?[A-Za-z0-9._-]{0,128}\.js$/;
 const nextPath=(path:string)=>{
  if(path.length>160)return false;const prefix=['/_next/static/','/profile/_next/static/'].find(value=>path.startsWith(value));if(!prefix)return false;
  const segments=path.slice(prefix.length).split('/');return segments.length<=7&&nextFile.test(segments[segments.length-1]!)&&segments.slice(0,-1).every(segment=>nextDirectory.test(segment));
 };
 const safePath=(path:string)=>{if(nextPath(path))return true;if(path.length>160||!path.startsWith('/'))return false;const segments=path.slice(1).split('/');return segments.length<=12&&file.test(segments[segments.length-1]!)&&segments.slice(0,-1).every(segment=>directory.test(segment));};
 const hostname=/^(?=.{1,100}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
 const scriptUrls=new Set<string>();
 for(const root of roots)for(const script of root.querySelectorAll('script[src]')){const raw=script.getAttribute('src');if(raw)scriptUrls.add(raw);}
 let entries:PerformanceEntry[]|undefined;
 try{const all=typeof performance?.getEntriesByType==='function'?performance.getEntriesByType('resource'):undefined;entries=Array.isArray(all)?all:undefined;}catch{entries=undefined;}
 const resources=(entries??[]).slice(0,limits.entries) as (PerformanceEntry&{initiatorType?:unknown;responseStatus?:unknown})[];
 for(const entry of resources)if(entry.initiatorType==='script'&&typeof entry.name==='string')scriptUrls.add(entry.name);
 const paths=new Set<string>(),hosts=new Set<string>();let redacted=0,nextRedacted=0;
 for(const raw of scriptUrls){
  let url:URL;try{url=new URL(raw,document.baseURI);}catch{redacted++;continue;}
  if(url.protocol!=='https:'||url.username||url.password){redacted++;continue;}
  if(url.origin==='https://www.hyatt.com'){if(safePath(url.pathname))paths.add(url.pathname);else if(url.pathname.includes('/_next/'))nextRedacted++;else redacted++;}
  else if(url.hostname!=='www.hyatt.com'&&hostname.test(url.hostname))hosts.add(url.hostname);else redacted++;
 }
 // Most useful first: Next.js manifests, page/app route chunks, runtime entry
 // chunks, then everything else; each group by name. Truncation drops the tail.
 const pathRank=(path:string)=>{const name=path.slice(path.lastIndexOf('/')+1);return /^_(?:build|ssg)Manifest\.js$/.test(name)?0:/\/(?:pages|app)\//.test(path)?1:/^(?:main|webpack|framework)[.-]/.test(name)?2:3;};
 const sortedPaths=[...paths].sort((a,b)=>pathRank(a)-pathRank(b)||(a<b?-1:a>b?1:0)),sortedHosts=[...hosts].sort();
 // Grouped fetch/XHR summaries: the URL is classified, never returned.
 const classes=['account','profile','member','session','auth'];
 const groups=new Map<string,HyattOverviewRequest&{n:number}>();
 for(const entry of resources){
  if(entry.initiatorType!=='fetch'&&entry.initiatorType!=='xmlhttprequest')continue;
  let url:URL;try{url=new URL(String(entry.name),document.baseURI);}catch{continue;}
  const scope=url.origin===location.origin?'same-origin' as const:url.protocol==='https:'&&url.hostname.endsWith('.hyatt.com')?'hyatt-subdomain' as const:'other' as const;
  const lower=url.pathname.toLowerCase(),path=(classes.find(word=>lower.includes(word))??'other') as HyattOverviewRequest['path'];
  const code=entry.responseStatus,status=typeof code==='number'&&Number.isInteger(code)&&(code===0||code>=100&&code<=599)?code:'unavailable' as const;
  const ms=entry.duration,duration=typeof ms!=='number'||!Number.isFinite(ms)||ms<0?'unavailable' as const:ms<100?'under-100' as const:ms<500?'100-499' as const:ms<2000?'500-1999' as const:'2000-plus' as const;
  const key=[entry.initiatorType,scope,path,status,duration].join('|'),group=groups.get(key)??{initiator:entry.initiatorType,scope,path,status,duration,count:'none',n:0};group.n++;groups.set(key,group);
 }
 const order=(values:readonly string[],value:string)=>values.indexOf(value);
 const rank=(group:HyattOverviewRequest)=>[order([...classes,'other'],group.path),order(['same-origin','hyatt-subdomain','other'],group.scope),order(['fetch','xmlhttprequest'],group.initiator),group.status==='unavailable'?1000:group.status,order(['under-100','100-499','500-1999','2000-plus','unavailable'],group.duration)];
 const sortedGroups=[...groups.values()].sort((a,b)=>{const x=rank(a),y=rank(b);for(let index=0;index<x.length;index++)if(x[index]!==y[index])return x[index]!-y[index]!;return 0;});
 const requests:HyattOverviewRequest[]=sortedGroups.slice(0,limits.requests).map(group=>({initiator:group.initiator,scope:group.scope,path:group.path,status:group.status,duration:group.duration,count:bucket(group.n)}));
 const timeline=entries===undefined?'unavailable' as const:entries.length===0?'empty' as const:'available' as const;
 // v16: finite metadata of the one navigation entry named exactly `href`. Clues
 // only: never authentication state or proof of response provenance.
 const missing=(state:HyattOverviewNavigation['state']):HyattOverviewNavigation=>({state,status:'unavailable',type:'unavailable',transfer:'unavailable',encoded:'unavailable',decoded:'unavailable',worker:'unavailable',redirects:'unavailable'});
 const navigation=(():HyattOverviewNavigation=>{
  let found:unknown;
  try{found=typeof performance?.getEntriesByType==='function'?performance.getEntriesByType('navigation'):undefined;}catch{return missing('unavailable');}
  if(!Array.isArray(found))return missing('unavailable');if(found.length===0)return missing('absent');
  const entry=found[0] as Record<string,unknown>|undefined;
  if(found.length!==1||!entry||typeof entry!=='object'||entry.entryType!=='navigation'||entry.name!==href)return missing('mismatch');
  const count=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
  const size=(value:unknown)=>!count(value)||!Number.isInteger(value)?'unavailable' as const:value===0?'zero' as const:(value as number)<1024?'1-1023' as const:(value as number)<16384?'1024-16383' as const:'16384-plus' as const;
  const code=entry.responseStatus,kind=entry.type,redirects=entry.redirectCount,start=entry.workerStart;
  return {state:'matched',status:typeof code==='number'&&Number.isInteger(code)&&code>=100&&code<=599?code:'unavailable',
   type:kind==='navigate'||kind==='reload'||kind==='prerender'?kind:kind==='back_forward'?'back-forward':typeof kind==='string'?'other':'unavailable',
   transfer:size(entry.transferSize),encoded:size(entry.encodedBodySize),decoded:size(entry.decodedBodySize),worker:count(start)?(start as number)>0:'unavailable',
   redirects:!count(redirects)||!Number.isInteger(redirects)?'unavailable':redirects===0?'none':redirects===1?'one':'many'};
 })();
 const result:HyattOverviewResources={version:3,
  components:{tags:tagRows,invalidNames:bucket(invalidNames),truncated:sortedTags.length>limits.tags,limit:limited?'traversal-limit':'complete'},
  scripts:{paths:sortedPaths.slice(0,limits.scripts),hosts:sortedHosts.slice(0,limits.hosts),redacted:bucket(redacted),nextRedacted:bucket(nextRedacted),truncated:sortedPaths.length>limits.scripts||sortedHosts.length>limits.hosts},
  timeline,entries:entries===undefined?'unavailable':bucket(entries.length),possiblyTruncated:entries!==undefined&&entries.length>=250,
  requests:timeline==='available'?requests:[],requestsTruncated:timeline==='available'&&sortedGroups.length>limits.requests,navigation};
 // Byte budget: drop the lowest-ranked rows first, marking truncation. The fixed
 // navigation object is never dropped.
 const size=()=>new TextEncoder().encode(JSON.stringify(result)).byteLength;
 while(size()>limits.bytes){
  if(result.scripts.paths.length>0){result.scripts.paths.pop();result.scripts.truncated=true;}
  else if(result.requests.length>0){result.requests.pop();result.requestsTruncated=true;}
  else if(result.components.tags.length>0){result.components.tags.pop();result.components.truncated=true;}
  else break;
 }
 return location.href===href?result:null;
 }
}
