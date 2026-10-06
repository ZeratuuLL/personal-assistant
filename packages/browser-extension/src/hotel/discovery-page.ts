export interface HotelEntryControl {
 tag:'input'|'button'|'select'|'element';type:string|null;name:string|null;id:string|null;
 role:string|null;testId:string|null;label:string|null;relevance:'search'|'unknown';
}
export interface HotelEntryLayout {
 totalElements:number;nativeControls:number;visibleNativeControls:number;
 authExcludedControls:number;openShadowHosts:number;frames:number;
}
export interface HotelEntryPublicFrame {
 kind:'hyatt-src'|'srcdoc'|'blank';path:string|null;id:string|null;title:string|null;visible:boolean;
}
export interface HotelEntryDiagnostics {
 omittedControls:{hidden:number;privateType:number;authContext:number;labelExcluded:number};
 customHosts:{tag:string;openShadow:boolean;nativeControls:number;genericControls:number}[];
 frames:{reason:'hidden'|'private-context'|'foreign-origin'|'path-rejected'|'public';origin:string|null}[];
}
export interface HotelEntryPageText {
 kind:'title'|'heading'|'status'|'leaf';text:string;
}
export interface HotelEntryBootstrapResourceBucket {
 total:number;status2xx:number;status3xx:number;status4xx:number;status5xx:number;statusUnknown:number;
 transferZero:number;transferNonzero:number;
}
export interface HotelEntryComposition {
 document:{pathClass:'homepage'|'search-results'|'other';navigationType:'navigate'|'reload'|'back_forward'|'prerender'|null;redirectCount:number|null;responseStatus:number|null;transfer:'zero'|'nonzero'|null};
 frames:{count:number;hiddenCount:number;sameOrigin:number;marriottSubdomain:number;thirdParty:number};
 scripts:{inline:number;external:number;sameOrigin:number;marriottSubdomain:number;thirdParty:number};
 bootstrap:{
  scriptTags:{appAsset:number;otherSameOrigin:number};
  resourceTiming:'available'|'unavailable'|'possibly-truncated'|'oversized';
  scriptResources:{appAsset:HotelEntryBootstrapResourceBucket;otherSameOrigin:HotelEntryBootstrapResourceBucket};
 };
 nextMarkers:boolean;
 titleClass:'none'|'marriott'|'other-public'|'private-or-oversized'|'access-denied'|'challenge'|'rate-limited';
 bodyTextLengthClass:'none'|'short'|'long';
}
export interface HotelEntryEvidence {
 readyState:'interactive'|'complete';controls:HotelEntryControl[];
 links:{label:string;path:string}[];scripts:string[];
 config:{nextData:boolean;nextRoot:boolean;envKeys:string[]};
 layout?:HotelEntryLayout;
 publicFrames?:HotelEntryPublicFrame[];
 diagnostics?:HotelEntryDiagnostics;
 pageText?:HotelEntryPageText[];
 composition?:HotelEntryComposition;
}
export interface HotelEntryPageResult {
 state:'ready'|'pending'|'access-denied'|'challenge'|'rate-limited'|'site-changed';
 evidence:HotelEntryEvidence|null;
}

// executeScript serializes this function alone. It runs in ISOLATED, reads no
// control values or application bodies, and neither invokes nor installs code.
// `rateLanding` (Marriott only): public room-selection links under /reservation/ may be
// listed; guest, payment, checkout, review and confirmation paths stay excluded, and
// every other guard is unchanged.
export function hotelDiscoveryPage(source:'marriott'|'hyatt',rateLanding=false):HotelEntryPageResult {
 const result=(state:HotelEntryPageResult['state'],evidence:HotelEntryEvidence|null=null):HotelEntryPageResult=>({state,evidence});
 const origin=source==='marriott'?'https://www.marriott.com':source==='hyatt'?'https://www.hyatt.com':null;
 const privateText=/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:access|refresh|session)[_-]?token\s*[:=]|eyJ[A-Za-z0-9_-]{16}|\d{7,}/i;
 const accountText=/account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?in|log[\s_-]?in|log[\s_-]?out|sign[\s_-]?out|register|enroll|member|loyalty|bonvoy|worldofhyatt|confirmation|payment|receipt/i;
 // Prose needs stricter exclusions than existing control labels. These guards
 // are repeated in the protocol because this function is serialized alone.
 const privateProse=/(?:api[\s_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[\s_-]?token|recent|history|saved|checkout|[<>]|https?:\/\//i;
 // Context checks classify private intent; numeric identifiers and public URLs
 // are not secrets by themselves and need not satisfy output-text redaction.
 const privateSupplementContext=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[\s_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[\s_-]?token|eyJ[A-Za-z0-9_-]{16}|recent|history|saved|checkout/i;
 const searchText=/\b(?:search|find\s+(?:a\s+)?hotels?|destination|location|check\s*(?:in|out)|arrival|departure|dates?|rooms?|guests?|adults?|children|child\s*ages?|nights?|use\s*points)\b/i;
 const searchRelated=(value:string)=>searchText.test(value.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]/g,' '));
 const clean=(raw:unknown,max=128):string|null=>typeof raw==='string'&&raw.length>0&&raw.length<=max&&!privateText.test(raw)?raw:null;
 const attribute=(element:Element,name:string)=>element.getAttribute(name);
 const nativeControl=(tag:string)=>['INPUT','BUTTON','SELECT'].includes(tag);
 const genericControl=(element:Element)=>source==='hyatt'&&!['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','TEXTAREA','IFRAME','INPUT','BUTTON','SELECT'].includes(element.tagName)&&['button','searchbox','combobox'].includes(attribute(element,'role')??'');
 // Generic widgets have no trustworthy native .form property. Do not invoke a
 // custom component getter to locate their ordinary containing form.
 const containingForm=(element:Element):Element|null=>{
  if(element.tagName==='FORM')return element;
  let ancestor=composedParent(element),depth=0;
  while(ancestor){
   if(++depth>64)throw Error('form ancestry bound');
   if(ancestor.tagName==='FORM')return ancestor;
   ancestor=composedParent(ancestor);
  }
  return null;
 };
 const composedParent=(element:Element):Element|null=>{
  if(element.assignedSlot)return element.assignedSlot;
  if(element.parentElement)return element.parentElement;
  return element.parentNode instanceof ShadowRoot?element.parentNode.host:null;
 };
 const visibility=new Map<Element,boolean>();
 const visible=(element:Element):boolean=>{
  const cached=visibility.get(element);if(cached!==undefined)return cached;
  const finish=(value:boolean)=>{visibility.set(element,value);return value;};
  if(element.getClientRects().length===0)return finish(false);
  let ancestor:Element|null=element,depth=0;
  while(ancestor){
   if(++depth>64||ancestor.hasAttribute('hidden')||attribute(ancestor,'aria-hidden')==='true')return finish(false);
   const style=getComputedStyle(ancestor);
   if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return finish(false);
   ancestor=composedParent(ancestor);
  }
  return finish(true);
 };
 // Both traversal steps and raw text are bounded. textContent/innerText on a
 // parent could traverse an arbitrarily large subtree or include hidden data.
 function walk(root:Node,limit:number,visit:(node:Node)=>boolean,shadow=false):boolean {
  const pending:{node:Node;roots:number;siblings:boolean}[]=[{node:root,roots:0,siblings:false}],seen=new Set<Node>();
  let steps=0;
  while(pending.length){
   const {node,roots,siblings}=pending.pop()!;
   // Every node/root transition consumes the same budget; slots are not expanded.
   if(++steps>limit||seen.has(node))return false;seen.add(node);
   if(siblings&&node.nextSibling)pending.push({node:node.nextSibling,roots,siblings:true});
   if(!visit(node))continue;
   if(shadow&&node.nodeType===1){
    const open=(node as Element).shadowRoot;
    if(open){
     if(!(open instanceof ShadowRoot)||open.host!==node||roots>=32)return false;
     pending.push({node:open,roots:roots+1,siblings:false});
    }
   }
   if(node.firstChild)pending.push({node:node.firstChild,roots,siblings:true});
  }
  return true;
 }
 function textLabel(element:Element,max=128):string|null {
  let raw='',tooLong=false;
  const complete=walk(element,96,node=>{
   if(node.nodeType===1){
    const child=node as Element;
    return !['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','INPUT','TEXTAREA','SELECT','IFRAME'].includes(child.tagName)&&visible(child);
   }
   if(node.nodeType===3){
    const text=node.nodeValue??'';
    if(text.length>512-raw.length)tooLong=true;
    else if(!tooLong)raw+=text;
   }
   return !tooLong;
  });
  return complete&&!tooLong?clean(raw.replace(/\s+/g,' ').trim(),max):null;
 }
 function publicUrl(raw:string|null,script:boolean):string|null {
  if(!raw||raw.length>2048)return null;
  try{
   const url=new URL(raw,origin+location.pathname),path=url.pathname;
   if(url.origin!==origin||url.username||url.password||!/^\/[A-Za-z0-9/_.~-]*$/.test(path)||accountText.test(path)||(rateLanding===true&&source==='marriott'?!/^\/reservation\//i.test(path)&&/reservation/i.test(path)||/checkout|guest|payment|review|confirm|book/i.test(path):/reservation|checkout/i.test(path)))return null;
   if(script){
    // Queries are not discarded from scripts: only literal public static assets
    // are evidence. Build hashes may contain long numbers, unlike control IDs.
    if(url.search||url.hash||!path.endsWith('.js')||!/static|clientlib|assets|bundle|scripts|dist|chunks/i.test(path)||/eyJ[A-Za-z0-9_-]{16}/.test(path))return null;
    return url.href.length<=1024?url.href:null;
   }
   return clean(path,512)&&/search|find|hotel|room|rate|destination/i.test(path)?path:null;
  }catch{return null;}
 }
 function metadata(element:Element):string {
  // This string stays in the page and is never returned. Large attributes cannot
  // turn privacy classification into an unbounded regular-expression scan.
  const tag=element.tagName.includes('-')&&element.tagName.length<=128?element.tagName:'';
  return [tag,...['id','name','role','data-testid','aria-label','autocomplete'].map(key=>{
   const raw=attribute(element,key);return raw&&raw.length<=256?raw:'';
  })].join(' ');
 }
 function sensitiveAutocomplete(element:Element):boolean {
  const raw=attribute(element,'autocomplete');
  // Oversized metadata cannot safely establish that a field is public.
  return !!raw&&(raw.length>256||raw.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code)$/i.test(token)));
 }
 try{
  if(!origin||location.origin!==origin)return result('site-changed');
  const root=document.documentElement;if(!root)return result('pending');
  const elements:Element[]=[],authForms=new Set<Element>(),privateControls=new Set<Element>(),genericControls=new Set<Element>();
  const config:HotelEntryEvidence['config']={nextData:false,nextRoot:false,envKeys:[]};
  const complete=walk(root,24000,node=>{
   if(node.nodeType!==1)return true;
   const element=node as Element,tag=element.tagName,id=['DIV','SCRIPT'].includes(tag)?attribute(element,'id'):null;
   if(id==='__NEXT_DATA__')config.nextData=true;
   if(id==='__next')config.nextRoot=true;
   elements.push(element);
   return !['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','TEXTAREA','IFRAME'].includes(tag);
  },source==='hyatt');
  if(!complete)return result('site-changed');
  const layout:HotelEntryLayout={totalElements:elements.length,nativeControls:0,visibleNativeControls:0,authExcludedControls:0,openShadowHosts:0,frames:0};
  // First identify auth forms, including controls associated by a form= ID. A
  // password appearing after a search-named input must still exclude that form.
  for(const element of elements){
   const tag=element.tagName;
   if(element.shadowRoot)layout.openShadowHosts++;
   if(tag==='IFRAME')layout.frames++;
   if(nativeControl(tag)){
    layout.nativeControls++;
    if(visible(element))layout.visibleNativeControls++;
   }
   const generic=genericControl(element);if(generic)genericControls.add(element);
   if(tag==='FORM'&&(accountText.test(metadata(element))||accountText.test((attribute(element,'action')??'').slice(0,512))))authForms.add(element);
   if(nativeControl(tag)||tag==='TEXTAREA'||generic){
    const type=(attribute(element,'type')??'text').toLowerCase();
    if((tag==='INPUT'||generic)&&['password','email'].includes(type)||sensitiveAutocomplete(element)){
     privateControls.add(element);
     const form=generic?containingForm(element):(element as HTMLInputElement|HTMLButtonElement|HTMLSelectElement|HTMLTextAreaElement).form;if(form)authForms.add(form);
     const tree=element.getRootNode();if(tree instanceof ShadowRoot)authForms.add(tree.host);
    }
   }
  }
  // Refusal text is inspected only on narrow, visibly rendered status elements.
  // No title/body dump, HTTP-status guess, or hidden challenge scaffold counts.
  let refusal:HotelEntryPageResult['state']|null=null,markerCount=0;
  for(const element of elements){
   if(['INPUT','BUTTON','SELECT','TEXTAREA','SCRIPT','STYLE','TEMPLATE'].includes(element.tagName))continue;
   if(!['H1','H2','H3'].includes(element.tagName)&&attribute(element,'role')!=='alert')continue;
   if(++markerCount>80)return result('site-changed');
   if(!visible(element))continue;
   const label=textLabel(element,240);if(!label)continue;
   if(/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected)|you (?:do not|don't) have permission to access(?: this (?:page|site|server))?)[.!]?$/i.test(label))refusal='access-denied';
   else if(/^(?:verify (?:that )?you are (?:a )?human|please verify (?:that )?you are (?:a )?human|verify your identity|security (?:check|verification)|are you a robot\?|checking your browser(?: before accessing)?|complete the (?:captcha|security check))[.!]?$/i.test(label)&&refusal!=='access-denied')refusal='challenge';
   else if(/^(?:(?:429\s*[-:]?\s*)?too many requests|rate limit(?:ed| exceeded)?|you (?:have |are )?(?:sent|sending|making) too many requests)[.!]?$/i.test(label)&&!refusal)refusal='rate-limited';
  }
  if(refusal)return result(refusal);
  if(!['interactive','complete'].includes(document.readyState))return result('pending');
  const evidence:HotelEntryEvidence={readyState:document.readyState as HotelEntryEvidence['readyState'],controls:[],links:[],scripts:[],config,layout};
  const diagnostics:HotelEntryDiagnostics={omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[],frames:[]};
  evidence.diagnostics=diagnostics;
  if(source==='marriott')evidence.pageText=[];
  const contexts=new Map<Element,{allowed:boolean;search:boolean;auth:boolean}>();
  function context(element:Element):{allowed:boolean;search:boolean;auth:boolean} {
   const cached=contexts.get(element);if(cached)return cached;
   const finish=(value:{allowed:boolean;search:boolean;auth:boolean})=>{contexts.set(element,value);return value;};
   const tag=element.tagName;
   const form=['INPUT','BUTTON','SELECT'].includes(tag)?(element as HTMLInputElement|HTMLButtonElement|HTMLSelectElement).form:null;
   let ancestor:Element|null=element,depth=0,search=false,auth=!!form&&authForms.has(form);
   while(ancestor){
    if(++depth>64)return finish({allowed:false,search:false,auth:false});
    if(authForms.has(ancestor))auth=true;
    const description=metadata(ancestor);
    if(accountText.test(description)||ancestor.tagName==='FOOTER')auth=true;
    if(ancestor!==element&&(attribute(ancestor,'role')==='search'||searchRelated(description)))search=true;
    ancestor=composedParent(ancestor);
   }
   return finish({allowed:!auth,search,auth});
  }
  // Existing descriptor context deliberately stays unchanged. Supplemental
  // Marriott prose and frame declarations also exclude history, explicit secret
  // metadata, sensitive ancestors and oversized classification attributes.
  const supplementalContexts=new Map<Element,boolean>();
  function publicSupplement(element:Element):boolean {
   const cached=supplementalContexts.get(element);if(cached!==undefined)return cached;
   const finish=(allowed:boolean)=>{supplementalContexts.set(element,allowed);return allowed;};
   if(!context(element).allowed)return finish(false);
   let ancestor:Element|null=element,depth=0;
   while(ancestor){
    if(++depth>64||privateControls.has(ancestor))return finish(false);
    // Editable and ARIA value widgets may render field values as ordinary leaf
    // text. Their descendants are not public prose, even without native inputs.
    const editable=attribute(ancestor,'contenteditable'),role=attribute(ancestor,'role');
    if(editable!==null&&(editable.length>5||editable.toLowerCase()!=='false')||['textbox','searchbox','combobox','listbox','option','spinbutton','slider'].includes(role??''))return finish(false);
    for(const key of ['id','name','role','data-testid','aria-label','autocomplete',...(ancestor.tagName==='FORM'?['action']:[])]){
     const raw=attribute(ancestor,key);
     if(raw&&(raw.length>512||accountText.test(raw)||privateSupplementContext.test(raw)))return finish(false);
    }
    // Optional class heuristics are bounded; ordinary metadata/auth checks apply
    // even when a framework produces a longer class list.
    const classes=attribute(ancestor,'class')??'';
    if(classes.length<=2048&&/(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes))return finish(false);
    if(ancestor.tagName.includes('-')&&(ancestor.tagName.length>128||privateSupplementContext.test(ancestor.tagName)))return finish(false);
    // A rendered leaf inside a control is not independent public page prose.
    if(['INPUT','BUTTON','SELECT','TEXTAREA'].includes(ancestor.tagName))return finish(false);
    ancestor=composedParent(ancestor);
   }
   return finish(true);
  }
  const documentTitle=elements.find(element=>element.tagName==='TITLE'&&element.parentElement?.tagName==='HEAD'&&element.parentElement.parentElement===root);
  if(source==='marriott'){
   const capped=(value:number)=>Math.min(24000,value),frames={count:0,hiddenCount:0,sameOrigin:0,marriottSubdomain:0,thirdParty:0},scripts={inline:0,external:0,sameOrigin:0,marriottSubdomain:0,thirdParty:0};
   const documentIdentity:HotelEntryComposition['document']={pathClass:location.pathname==='/'?'homepage':location.pathname==='/search/findHotels.mi'?'search-results':'other',navigationType:null,redirectCount:null,responseStatus:null,transfer:null};
   try{
    const navigations=performance.getEntriesByType('navigation');
    if(Array.isArray(navigations)&&navigations.length===1&&navigations[0]&&typeof navigations[0]==='object'){
     const entry=navigations[0] as {type?:unknown;redirectCount?:unknown;responseStatus?:unknown;transferSize?:unknown},type=entry.type;
     if(typeof type==='string'&&['navigate','reload','back_forward','prerender'].includes(type)){
      const redirectCount=entry.redirectCount,responseStatus=entry.responseStatus,transferSize=entry.transferSize;
      documentIdentity.navigationType=type as HotelEntryComposition['document']['navigationType'];
      documentIdentity.redirectCount=Number.isSafeInteger(redirectCount)&&Number(redirectCount)>=0&&Number(redirectCount)<=20?Number(redirectCount):null;
      documentIdentity.responseStatus=Number.isInteger(responseStatus)&&Number(responseStatus)>=100&&Number(responseStatus)<=599?Number(responseStatus):null;
      documentIdentity.transfer=typeof transferSize==='number'&&Number.isFinite(transferSize)&&transferSize>=0?(transferSize===0?'zero':'nonzero'):null;
     }
    }
   }catch{
    // Navigation identity is supplementary. Getter/call failures retain only
    // the closed current-path class and never erase DOM-derived evidence.
   }
   const resourceBucket=():HotelEntryBootstrapResourceBucket=>({total:0,status2xx:0,status3xx:0,status4xx:0,status5xx:0,statusUnknown:0,transferZero:0,transferNonzero:0});
   const bootstrap:HotelEntryComposition['bootstrap']={scriptTags:{appAsset:0,otherSameOrigin:0},resourceTiming:'unavailable',scriptResources:{appAsset:resourceBucket(),otherSameOrigin:resourceBucket()}};
   const appAsset=(raw:string):boolean=>{
    try{const url=new URL(raw,document.baseURI);return !url.username&&!url.password&&url.origin===origin&&url.pathname.startsWith('/mi-assets/mi-static/')&&url.pathname.endsWith('.js');}catch{return false;}
   };
   const classify=(raw:string|null,inline=false):'inline'|'sameOrigin'|'marriottSubdomain'|'thirdParty'=>{
    if(inline&&(!raw||raw.trim()===''))return 'inline';
    if(!raw||raw.trim()===''||raw==='about:blank'||raw.startsWith('about:srcdoc'))return 'sameOrigin';
    try{const url=new URL(raw,document.baseURI);if(url.username||url.password)return 'thirdParty';if(url.origin===origin)return 'sameOrigin';if(url.protocol==='https:'&&(url.hostname==='marriott.com'||url.hostname.endsWith('.marriott.com')))return 'marriottSubdomain';return 'thirdParty';}catch{return 'thirdParty';}
   };
   for(const element of elements){
    if(element.tagName==='IFRAME'){
     frames.count=capped(frames.count+1);
     if(!visible(element)){frames.hiddenCount=capped(frames.hiddenCount+1);continue;}
     // A private frame still contributes to the aggregate count, but its URL is
     // never inspected or classified.
     if(!publicSupplement(element))continue;
     const kind=classify(element.hasAttribute('srcdoc')?'about:srcdoc':attribute(element,'src'));frames[kind as 'sameOrigin'|'marriottSubdomain'|'thirdParty']=capped(frames[kind as 'sameOrigin'|'marriottSubdomain'|'thirdParty']+1);
    }else if(element.tagName==='SCRIPT'){
     const raw=attribute(element,'src'),kind=classify(raw,true);scripts[kind]=capped(scripts[kind]+1);if(kind!=='inline')scripts.external=capped(scripts.external+1);
     if(kind==='sameOrigin'&&raw)bootstrap.scriptTags[appAsset(raw)?'appAsset':'otherSameOrigin']=capped(bootstrap.scriptTags[appAsset(raw)?'appAsset':'otherSameOrigin']+1);
    }
   }
   // ResourceTiming is an already-recorded browser ledger. Export only closed
   // aggregate classes: never resource names, paths, timings, or headers.
   try{
    const resources=performance.getEntriesByType('resource');
    if(Array.isArray(resources)&&resources.length<250){
     const candidate={appAsset:resourceBucket(),otherSameOrigin:resourceBucket()};
     for(const resource of resources){
      const entry=resource as {initiatorType?:unknown;name?:unknown;transferSize?:unknown;responseStatus?:unknown};
      if(!entry||typeof entry!=='object'||entry.initiatorType!=='script'||typeof entry.name!=='string'||typeof entry.transferSize!=='number'||!Number.isFinite(entry.transferSize))continue;
      let url:URL;try{url=new URL(entry.name,document.baseURI);}catch{continue;}
      if(url.username||url.password||url.origin!==origin)continue;
      const bucket=candidate[appAsset(url.href)?'appAsset':'otherSameOrigin'];bucket.total=capped(bucket.total+1);
      const status=entry.responseStatus;
      const statusKey=typeof status==='number'&&Number.isInteger(status)&&status>=200&&status<300?'status2xx':typeof status==='number'&&Number.isInteger(status)&&status>=300&&status<400?'status3xx':typeof status==='number'&&Number.isInteger(status)&&status>=400&&status<500?'status4xx':typeof status==='number'&&Number.isInteger(status)&&status>=500&&status<600?'status5xx':'statusUnknown';
      bucket[statusKey]=capped(bucket[statusKey]+1);bucket[entry.transferSize<=0?'transferZero':'transferNonzero']=capped(bucket[entry.transferSize<=0?'transferZero':'transferNonzero']+1);
     }
     bootstrap.scriptResources=candidate;bootstrap.resourceTiming='available';
    }else if(Array.isArray(resources))bootstrap.resourceTiming=resources.length>2048?'oversized':'possibly-truncated';
   }catch{
    // Supplementary diagnostics never erase the DOM-derived composition.
   }
   let rawTitle='';if(documentTitle)for(let node=documentTitle.firstChild;node;node=node.nextSibling)if(node.nodeType===3&&rawTitle.length<=256)rawTitle+=(node.nodeValue??'').slice(0,257-rawTitle.length);
   const normalizedTitle=rawTitle.replace(/\s+/g,' ').trim(),refusalTitle=/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected)|you (?:do not|don't) have permission to access)/i.test(normalizedTitle)?'access-denied':/^(?:(?:429\s*[-:]?\s*)?too many requests|rate limit(?:ed| exceeded)?)/i.test(normalizedTitle)?'rate-limited':/(?:checking your browser|just a moment|verifying|please wait|verify (?:that )?you are (?:a )?human)/i.test(normalizedTitle)?'challenge':null;
   const titleClass:HotelEntryComposition['titleClass']=normalizedTitle===''?'none':refusalTitle??(normalizedTitle.length>256||privateText.test(normalizedTitle)||accountText.test(normalizedTitle)?'private-or-oversized':/marriott/i.test(normalizedTitle)?'marriott':'other-public');
   let bodyLength=0;const body=elements.find(element=>element.tagName==='BODY'&&element.parentElement===root);
   if(body)walk(body,24000,node=>{
    if(node.nodeType===1){
     const element=node as Element;
     if(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','BUTTON','SELECT','TEXTAREA'].includes(element.tagName))return false;
     const role=(attribute(element,'role')??'').toLowerCase();
     if(['button','textbox','searchbox','combobox','listbox','option','spinbutton','slider'].includes(role)||!publicSupplement(element))return false;
     return true;
    }
    if(node.nodeType===3)try{bodyLength=Math.min(4097,bodyLength+(node.nodeValue??'').length);}catch{bodyLength=4097;}
    return bodyLength<=4096;
   });
   evidence.composition={document:documentIdentity,frames,scripts,bootstrap,nextMarkers:config.nextData||config.nextRoot,titleClass,bodyTextLengthClass:bodyLength===0?'none':bodyLength<=4096?'short':'long'};
  }
  let textStopped=false;
  const textSeen=new Set<string>();
  function inspectText(element:Element):void {
   if(textStopped||!evidence.pageText)return;
   const tag=element.tagName;
   if(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','BUTTON','SELECT','TEXTAREA'].includes(tag)||tag==='TITLE'&&element!==documentTitle)return;
   const role=attribute(element,'role');
   const kind:HotelEntryPageText['kind']|null=element===documentTitle?'title':
    ['H1','H2','H3'].includes(tag)?'heading':['alert','status'].includes(role??'')?'status':['P','DIV','SPAN'].includes(tag)?'leaf':null;
   if(!kind||element.firstElementChild||kind!=='title'&&!visible(element)||!publicSupplement(element))return;
   // Direct text nodes only: no body/container concatenation, HTML or values.
   // A title is explicitly nonvisible document metadata, never a visible marker.
   let raw='',nodes=0;
   for(let node=element.firstChild;node;node=node.nextSibling){
    if(++nodes>96)return;
    if(node.nodeType!==3)continue;
    const text=node.nodeValue??'';if(text.length>512-raw.length)return;raw+=text;
   }
   const text=clean(raw.replace(/\s+/g,' ').trim(),160);
   if(!text||accountText.test(text)||privateProse.test(text))return;
   const key=kind+'\n'+text;if(textSeen.has(key))return;
   const row={kind,text};
   if(evidence.pageText.length>=12||new TextEncoder().encode(JSON.stringify([...evidence.pageText,row])).byteLength>2048){textStopped=true;return;}
   textSeen.add(key);evidence.pageText.push(row);
  }
  function label(element:Element,generic=false):string|null {
   for(const name of ['aria-label','placeholder','title']){
    const raw=attribute(element,name);
    // Empty benign metadata may fall through. A nonempty rejected attribute,
    // including oversized whitespace, must not be hidden by another source.
    if(raw!==null){if(raw.length<=128&&!privateText.test(raw)&&/^\s*$/.test(raw))continue;return clean(raw);}
   }
   if(generic)return null;
   if(element.tagName==='BUTTON')return textLabel(element);
   const labels=(element as HTMLInputElement|HTMLSelectElement).labels;
   if(labels&&labels.length>0&&labels.length<=4){
    for(let index=0;index<labels.length;index++){
     const associated=labels[index];if(associated&&visible(associated)){const found=textLabel(associated);if(found)return found;}
    }
   }
   return null;
  }
  if(source==='hyatt'){
   // Count physical descendants of each walked node once, including ordinary
   // children and open-shadow children. Slots are not expanded and no subtree
   // traversal is introduced. These are structural counts, not public controls.
   const counts=new Map<Element,{nativeControls:number;genericControls:number;publicRendered:boolean}>();
   for(let index=elements.length-1;index>=0;index--){
    const element=elements[index]!,own=counts.get(element)??{nativeControls:0,genericControls:0,publicRendered:false};
    counts.set(element,own);
    const parent=element.parentElement??(element.parentNode instanceof ShadowRoot?element.parentNode.host:null);
    if(parent){
     const aggregate=counts.get(parent)??{nativeControls:0,genericControls:0,publicRendered:false};
     aggregate.nativeControls+=own.nativeControls+Number(nativeControl(element.tagName));
     aggregate.genericControls+=own.genericControls+Number(genericControls.has(element));
     if(!aggregate.publicRendered)aggregate.publicRendered=own.publicRendered||visible(element)&&context(element).allowed;
     counts.set(parent,aggregate);
    }
   }
   const visibleHost=(element:Element,publicDescendant:boolean):boolean=>{
    if(visible(element))return true;
    if(!publicDescendant||getComputedStyle(element).display!=='contents')return false;
    // display:contents hosts have no box. A walked public rendered descendant
    // proves rendering, but does not waive any host/composed-ancestor CSS gate.
    let ancestor:Element|null=element,depth=0;
    while(ancestor){
     if(++depth>64||ancestor.hasAttribute('hidden')||attribute(ancestor,'aria-hidden')==='true')return false;
     const style=getComputedStyle(ancestor);
     if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;
     ancestor=composedParent(ancestor);
    }
    return true;
   };
   for(const element of elements){
    if(diagnostics.customHosts.length>=32)break;
    const tag=element.tagName.toLowerCase();
    // Public context does not make an identifier safe to export: redact the
    // tag independently and never read custom properties or component state.
    if(!/^[a-z][a-z0-9._-]*-[a-z0-9._-]+$/.test(tag)||!clean(tag)||accountText.test(tag)||!visibleHost(element,counts.get(element)!.publicRendered)||!context(element).allowed)continue;
    const own=counts.get(element)!;
    diagnostics.customHosts.push({tag,openShadow:!!element.shadowRoot,nativeControls:own.nativeControls,genericControls:own.genericControls});
   }
  }
  function inspectFrame(element:Element):void {
   const diagnose=(reason:HotelEntryDiagnostics['frames'][number]['reason'],declaredOrigin:string|null=null)=>{
    if(diagnostics.frames.length<(source==='marriott'?4:8))diagnostics.frames.push({reason,origin:declaredOrigin});
   };
   if(!visible(element)){diagnose('hidden');return;}
   if(!(source==='marriott'?publicSupplement(element):context(element).allowed)){diagnose('private-context');return;}
   // Read declarations only after public/visible gates. Neither the diagnostic
   // nor publicFrames proves a loaded origin or authorizes frame-content access.
   let kind:HotelEntryPublicFrame['kind'],path:string|null=null,declaredOrigin:string|null=null;
   if(element.hasAttribute('srcdoc'))kind='srcdoc';
   else{
    const raw=attribute(element,'src');
    if(raw===null||raw===''||raw==='about:blank')kind='blank';
    else{
     if(raw.length>2048){diagnose('path-rejected');return;}
     try{
      const url=new URL(raw,document.baseURI);
      const publicPath=/^\/(?!\/)[A-Za-z0-9/_.~-]*$/.test(url.pathname)&&clean(url.pathname,512)&&!accountText.test(url.pathname)&&!/checkout/i.test(url.pathname);
      const safeOrigin=url.protocol==='https:'&&!url.username&&!url.password&&clean(url.origin,256)&&!accountText.test(url.origin)?url.origin:null;
      if(!publicPath||!safeOrigin){diagnose('path-rejected');return;}
      if(url.origin!==origin){diagnose('foreign-origin',safeOrigin);return;}
      kind='hyatt-src';path=url.pathname;declaredOrigin=safeOrigin;
     }catch{diagnose('path-rejected');return;}
    }
   }
   diagnose('public',declaredOrigin);
   if(source!=='hyatt'||(evidence.publicFrames?.length??0)>=8)return;
   const publicLabel=(raw:string|null):string|null=>{const value=clean(raw);return value&&!accountText.test(value)?value:null;};
   (evidence.publicFrames??=[]).push({kind,path,id:publicLabel(attribute(element,'id')),title:publicLabel(attribute(element,'title')),visible:true});
  }
  const links:{label:string;path:string;search:boolean}[]=[];
  for(const element of elements){
   const tag=element.tagName,generic=genericControls.has(element),native=nativeControl(tag);
   if(native||generic){
    const type=attribute(element,'type'),privateType=['hidden','password','email'].includes((type??'text').toLowerCase());
    if(privateControls.has(element)||(tag==='INPUT'||generic)&&privateType){if(diagnostics)diagnostics.omittedControls.privateType++;continue;}
    if(!visible(element)){if(diagnostics)diagnostics.omittedControls.hidden++;continue;}
    const scope=context(element);if(!scope.allowed){if(native&&scope.auth)layout.authExcludedControls++;if(diagnostics)diagnostics.omittedControls.authContext++;continue;}
    const description=metadata(element),displayLabel=label(element,generic);
    if(accountText.test(description)||displayLabel&&accountText.test(displayLabel)){if(diagnostics)diagnostics.omittedControls.labelExcluded++;continue;}
    const relevance=scope.search||searchRelated(description+' '+(displayLabel??''))||native&&type==='search'?'search':'unknown';
    const control:HotelEntryControl={tag:generic?'element':tag.toLowerCase() as HotelEntryControl['tag'],type:generic?null:clean(type),name:clean(attribute(element,'name')),id:clean(attribute(element,'id')),role:clean(attribute(element,'role')),testId:clean(attribute(element,'data-testid')),label:displayLabel,relevance};
    const firstUnknown=evidence.controls.findIndex(candidate=>candidate.relevance==='unknown');
    if(relevance==='search'&&firstUnknown>=0)evidence.controls.splice(firstUnknown,0,control);else evidence.controls.push(control);
    if(evidence.controls.length>40)evidence.controls.pop();
   }
   if(tag==='IFRAME'&&(source==='hyatt'?((evidence.publicFrames?.length??0)<8||diagnostics.frames.length<8):diagnostics.frames.length<4))inspectFrame(element);
   if(source==='marriott')inspectText(element);
   // An accessible anchor can be both a widget descriptor and a public route.
   // Private or excluded control candidates already continued above.
   if(tag==='A'&&visible(element)){
    const scope=context(element);if(!scope.allowed)continue;
    const path=publicUrl(attribute(element,'href'),false);if(!path)continue;
    const rawLabel=attribute(element,'aria-label');
    const displayLabel=rawLabel===null||rawLabel.length<=120&&!privateText.test(rawLabel)&&/^\s*$/.test(rawLabel)?textLabel(element,120):clean(rawLabel,120);
    if(!displayLabel||accountText.test(displayLabel)||links.some(link=>link.path===path&&link.label===displayLabel))continue;
    const search=/\b(?:search|find\s+(?:a\s+)?hotels?)\b/i.test(displayLabel)||/(?:^|[/_.~-])(?:search|find|rooms?|rates?)(?=$|[/_.~-])/i.test(path);
    const link={label:displayLabel,path,search},firstDirectory=links.findIndex(candidate=>!candidate.search);
    if(search&&firstDirectory>=0)links.splice(firstDirectory,0,link);else links.push(link);
    if(links.length>15)links.pop();
   }else if(tag==='SCRIPT'&&evidence.scripts.length<24){
    const url=publicUrl(attribute(element,'src'),true);
    if(url&&!evidence.scripts.includes(url))evidence.scripts.push(url);
   }
  }
  evidence.links=links.map(({label,path})=>({label,path}));
  if(source==='hyatt'){
   // Resource names can reveal already-loaded modules absent from DOM scripts.
   // No fetch, timing/property dump or observer; reuse the literal static filter.
   const supplemental:string[]=[];
   try{
    const resources=performance.getEntriesByType('resource');
    if(Array.isArray(resources)&&resources.length<=2048){
     for(const resource of resources){
      const name=resource.name,url=typeof name==='string'?publicUrl(name,true):null;
      if(url&&evidence.scripts.length+supplemental.length<24&&!evidence.scripts.includes(url)&&!supplemental.includes(url))supplemental.push(url);
     }
    }
    evidence.scripts.push(...supplemental);
   }catch{
    // A supplementary source failure must not erase valid DOM evidence. Partial
    // additions are discarded because the append occurs only after enumeration.
   }
  }
  // ISOLATED usually has no page __ENV. Never cross into MAIN, invoke a root
  // accessor, or inspect configuration values/hydration bodies to fill that gap.
  const environment=Object.getOwnPropertyDescriptor(globalThis,'__ENV');
  if(environment&&'value' in environment&&environment.value&&typeof environment.value==='object'&&!Array.isArray(environment.value)){
   const prototype=Object.getPrototypeOf(environment.value);
   if(prototype===null||prototype===Object.prototype){
    const keys=Object.getOwnPropertyNames(environment.value);
    for(let index=0;index<Math.min(keys.length,128)&&config.envKeys.length<20;index++){
     const key=keys[index];if(key&&clean(key)&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))config.envKeys.push(key);
    }
   }
  }
  // Arrays are bounded samples, additionally subject to complete-record byte
  // eviction. Omission never proves a control/link is absent from the page.
  const bytes=()=>new TextEncoder().encode(JSON.stringify(evidence)).byteLength;
  while(bytes()>23*1024){
   // Supplemental diagnostics and frames are evicted before existing evidence.
   if(evidence.pageText){evidence.pageText.pop();if(!evidence.pageText.length)delete evidence.pageText;}
   else if(evidence.diagnostics)delete evidence.diagnostics;
   else if(evidence.publicFrames?.length){evidence.publicFrames.pop();if(!evidence.publicFrames.length)delete evidence.publicFrames;}
   else if(links.length&&!links[links.length-1]!.search){links.pop();evidence.links.pop();}
   else if(evidence.scripts.length)evidence.scripts.pop();
   else if(evidence.controls.length&&evidence.controls[evidence.controls.length-1]!.relevance==='unknown')evidence.controls.pop();
   else if(evidence.links.length){links.pop();evidence.links.pop();}
   else if(evidence.controls.length)evidence.controls.pop();
   else return result('site-changed');
  }
  // Leave space for the host's source/profile/time/phase envelope inside24 KiB.
  if(location.origin!==origin)return result('site-changed');
  return result('ready',evidence);
 }catch{return result('site-changed');}
}
