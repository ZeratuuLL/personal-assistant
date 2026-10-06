import type {HyattAccountStructure,HyattStructureSample,HyattAccountOverview,HyattOverviewLabel,HyattOverviewLabelTag,HyattOverviewPairing} from './hyatt-bootstrap-protocol.js';

// Developer-only, serialized alone into the owned, pinned Hyatt loyalty document.
// It matches only the existing canonical sign-in phrases and returns finite
// structural signatures: no text, attribute value, ID, URL, account value or
// digest. It never clicks, focuses, types, reads forms or touches storage.
// `stable` is set by the flow from two reads; null means the pin was lost.
// With `overviewUrl` (v9 account-overview target only) the result also carries
// finite `overview` evidence; identity values are only tested against the account
// reader's pattern and never returned, stored or digested. Without it the
// loyalty result is unchanged.
export function hyattAccountStructurePage(href:string,accountUrl:string,traditionalUrl:string,overviewUrl?:string):(HyattAccountStructure&{overview?:HyattAccountOverview})|null {
 try{return read();}catch{return null;}
 function read():(HyattAccountStructure&{overview?:HyattAccountOverview})|null {
 const normalize=(value:string)=>value.replace(/\s+/g,' ').trim();
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const count=(value:number)=>value===0?'none' as const:value===1?'one' as const:'many' as const;
 if(location.origin!=='https://www.hyatt.com'||location.href!==href)return null;
 const roots:(Document|ShadowRoot)[]=[document];let nodes=0;
 const query=(selector:string):Element[]=>roots.flatMap(root=>[...root.querySelectorAll(selector)]);
 // Finite readiness sample over the open roots seen so far: counts and buckets
 // only. A custom-element host without an open shadow root is only counted; it
 // does not show that the element has a closed root.
 const bucket=(value:number)=>value===0?'none' as const:value<10?'1-9' as const:value<100?'10-99' as const:value<1000?'100-999' as const:'1000+' as const;
 const sample=(controls:{visibleSignIn:number;accountMenu:number;signedInControl:number;bannerSignIn:number}):HyattStructureSample=>{
  const custom=query('*').filter(element=>element.tagName.includes('-'));
  const notices=query('h1,h2,[role="alert"]').filter(visible).map(element=>normalize(element.textContent??''));
  const notice=notices.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value))?'access-denied' as const:
   query('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]').some(visible)||notices.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value))?'challenge' as const:
   notices.some(value=>/^(?:something went wrong|we(?:'|’)re sorry|page not found|an error (?:has )?occurred)(?:[.!:]|$)/i.test(value))?'site-error' as const:'none' as const;
  const bodyLength=normalize(document.body?.textContent??'').length;
  const state=document.readyState;
  const undefinedElement=(element:Element)=>{try{return element.matches(':not(:defined)');}catch{return false;}};
  return {readyState:state==='loading'||state==='interactive'||state==='complete'?state:'other',elements:bucket(nodes),undefinedCustom:bucket(custom.filter(undefinedElement).length),
   customWithoutOpenRoot:bucket(custom.filter(element=>!element.shadowRoot).length),iframes:bucket(query('iframe').length),bodyText:bodyLength===0?'empty':bodyLength<500?'short':'long',
   route:canonicalPath(location.href)===canonicalPath(accountUrl)?'account-page':overviewUrl!==undefined&&canonicalPath(location.href)===canonicalPath(overviewUrl)?'account-overview':'other',notice,
   visibleSignIn:count(controls.visibleSignIn),accountMenu:count(controls.accountMenu),signedInControl:count(controls.signedInControl),bannerSignIn:count(controls.bannerSignIn)};
 };
 const canonicalPath=(raw:string)=>{const url=new URL(raw);return url.origin+url.pathname;};
 // Overview evidence, computed only when `overviewUrl` was supplied.
 const overviewOf=(complete:boolean):HyattAccountOverview=>{
  const none:HyattOverviewPairing={count:'none',valid:false};
  const blank:HyattOverviewLabel={labels:'none',tags:[],shadow:false,labelControl:none,dtDd:none,ariaLabelledby:none,adjacentSibling:none};
  if(!complete)return {memberId:blank,worldOfHyattNumber:blank,myAccountHeading:'none',myAccountControl:'none',signOut:'none'};
  // The account reader's identifier pattern; values are tested, then dropped.
  const validValue=(element:Element)=>/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(normalize(element instanceof HTMLInputElement?element.value:element.textContent??''));
  const pairing=(values:Element[]):HyattOverviewPairing=>{const shown=values.filter(visible);return {count:count(shown.length),valid:shown.length>0&&shown.every(validValue)};};
  const tagOf=(element:Element):HyattOverviewLabelTag=>{const tag=element.tagName;return tag==='LABEL'?'label':tag==='DT'?'dt':tag==='TH'?'th':/^H[1-6]$/.test(tag)||element.getAttribute('role')==='heading'?'heading':tag==='SPAN'?'span':tag==='DIV'?'div':tag==='P'?'p':tag==='STRONG'||tag==='B'?'strong':'other';};
  const order:HyattOverviewLabelTag[]=['label','dt','th','heading','span','div','p','strong','other'];
  // Large containers are skipped before any text is read: an innermost label
  // element has at most a few children, and this keeps each read bounded.
  const all=query('*').filter(element=>element.childElementCount<=4&&!['SCRIPT','STYLE','TEMPLATE','NOSCRIPT'].includes(element.tagName));
  const label=(pattern:RegExp):HyattOverviewLabel=>{
   const exact=(element:Element)=>pattern.test(normalize(element.textContent??''));
   // Innermost visible elements whose whole text is the label.
   const found=all.filter(element=>exact(element)&&![...element.children].some(exact)&&visible(element));
   // Exactly the account reader's own lookup: a visible `label`, its control or
   // first nested input/span/div.
   const controls=query('label').filter(element=>visible(element)&&exact(element)).flatMap(element=>{const control=(element as HTMLLabelElement).control??element.querySelector('input,span,div');return control?[control]:[];});
   const dd=found.flatMap(element=>{const dt=element.closest('dt'),next=dt?.nextElementSibling;return next?.tagName==='DD'?[next]:[];});
   const labelled=found.flatMap(element=>{
    if(!element.id)return [];const root=element.getRootNode() as Document|ShadowRoot;
    return [...root.querySelectorAll('[aria-labelledby]')].filter(target=>(target.getAttribute('aria-labelledby')??'').split(/\s+/).includes(element.id));
   });
   const siblings=found.flatMap(element=>element.closest('dt')||!element.nextElementSibling?[]:[element.nextElementSibling]);
   const tags=new Set(found.map(tagOf));
   return {labels:count(found.length),tags:order.filter(tag=>tags.has(tag)),shadow:found.some(element=>element.getRootNode()!==document),
    labelControl:pairing(controls),dtDd:pairing(dd),ariaLabelledby:pairing(labelled),adjacentSibling:pairing(siblings)};
  };
  const exactCount=(elements:Element[],pattern:RegExp)=>count(elements.filter(element=>visible(element)&&texts(element).some(value=>pattern.test(value))).length);
  return {memberId:label(/^Member ID$/i),worldOfHyattNumber:label(/^World of Hyatt Number$/i),
   myAccountHeading:count(query('h1,h2,h3,h4,h5,h6,[role="heading"]').filter(element=>visible(element)&&/^my account$/i.test(normalize(element.textContent??''))).length),
   myAccountControl:exactCount(query('a,button,[role="button"]'),/^my account$/i),signOut:exactCount(query('a,button,[role="button"]'),/^sign out$/i)};
 };
 const empty=(limit:'complete'|'traversal-limit'):HyattAccountStructure&{overview?:HyattAccountOverview}=>({version:1,limit,stable:false,visibleSignIn:'none',accountMenu:'none',signedInControl:'none',signatures:[],truncated:false,samples:[sample({visibleSignIn:0,accountMenu:0,signedInControl:0,bannerSignIn:0})],...(overviewUrl!==undefined?{overview:overviewOf(false)}:{})});
 for(let index=0;index<roots.length;index++){
  if(roots.length>128)return empty('traversal-limit');
  for(const element of roots[index]!.querySelectorAll('*')){
   if(++nodes>24000)return empty('traversal-limit');
   if(element.shadowRoot)roots.push(element.shadowRoot);
  }
 }
 const texts=(element:Element)=>{const label=normalize(element.getAttribute('aria-label')??''),text=normalize(element.textContent??'');return [label,text,normalize(label+' '+text)];};
 const controls=query('a,button,[role="button"]');
 // Existing predicates only: canonical sign-in phrases and the unchanged
 // signed-in controls; the exact v6 account-menu button for the menu count.
 const phraseOf=(element:Element)=>{const values=texts(element);return values.some(value=>/^(?:your account )?sign in or join$/i.test(value))?'sign-in-or-join' as const:values.some(value=>/^sign in$/i.test(value))?'sign-in' as const:undefined;};
 const signedInControl=controls.filter(element=>visible(element)&&texts(element).some(value=>/^sign out$/i.test(value)||/^my account$/i.test(value))).length;
 const accountMenu=query('button').filter(element=>visible(element)&&/^your account$/i.test(normalize(element.getAttribute('aria-label')??''))&&['menu','true'].includes(element.getAttribute('aria-haspopup')??'')).length;
 const accountPath=canonicalPath(accountUrl),traditionalPath=canonicalPath(traditionalUrl);
 const overviewPath=overviewUrl!==undefined?canonicalPath(overviewUrl):undefined;
 const targetOf=(element:Element)=>{
  const raw=element.tagName==='A'?element.getAttribute('href'):element.tagName==='BUTTON'?element.getAttribute('formaction'):null;
  if(raw===null)return 'absent' as const;
  let url:URL;try{url=new URL(raw,document.baseURI);}catch{return 'invalid' as const;}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return 'invalid' as const;
  if(url.origin!=='https://www.hyatt.com')return 'other-origin' as const;
  const path=url.origin+url.pathname;return path===traditionalPath?'traditional-login' as const:path===accountPath?'account-page' as const:path===overviewPath?'account-overview' as const:'same-origin-other' as const;
 };
 // Ancestry crosses open shadow boundaries through each root's host.
 const ancestry=(element:Element)=>{
  const found={header:false,banner:false,nav:false,footer:false,main:false};let node:Element|null=element,steps=0;
  while(node&&steps++<512){
   const parent:Element|null=node.parentElement??(node.getRootNode() instanceof ShadowRoot?(node.getRootNode() as ShadowRoot).host:null);node=parent;if(!node)break;
   const tag=node.tagName,role=node.getAttribute('role');
   if(tag==='HEADER')found.header=true;if(role==='banner')found.banner=true;if(tag==='NAV'||role==='navigation')found.nav=true;
   if(tag==='FOOTER'||role==='contentinfo')found.footer=true;if(tag==='MAIN'||role==='main')found.main=true;
  }
  return found;
 };
 const enumOf=<T extends string>(value:string|null,allowed:readonly T[]):T|'absent'|'other'=>value===null?'absent':(allowed as readonly string[]).includes(value)?value as T:'other';
 const counts=new Map<string,number>();let visibleSignIn=0,bannerSignIn=0;
 for(const element of controls){
  const phrase=phraseOf(element);if(!phrase)continue;const shown=visible(element);if(shown)visibleSignIn++;
  // Count of the account page's v7 banner shape (visible canonical control under
  // banner + navigation, no footer/main); diagnostics only.
  if(shown&&phrase==='sign-in-or-join'){const found=ancestry(element);if(found.banner&&found.nav&&!found.footer&&!found.main)bannerSignIn++;}
  const tag=element.tagName==='A'?'anchor':element.tagName==='BUTTON'?'button':element.getAttribute('role')==='button'?'role-button':'other';
  const disabled=(element as HTMLButtonElement).disabled===true||element.matches(':disabled')||element.getAttribute('aria-disabled')==='true';
  const key=JSON.stringify({phrase,tag,visible:shown,...ancestry(element),shadow:element.getRootNode()!==document,target:targetOf(element),
   yourAccountLabel:/^your account$/i.test(normalize(element.getAttribute('aria-label')??'')),haspopup:enumOf(element.getAttribute('aria-haspopup'),['menu','true']),expanded:enumOf(element.getAttribute('aria-expanded'),['true','false']),disabled});
  counts.set(key,(counts.get(key)??0)+1);
 }
 const keys=[...counts.keys()].sort(),limit=8;
 const signatures=keys.slice(0,limit).map(key=>({count:counts.get(key)!>1?'many' as const:'one' as const,...JSON.parse(key)}));
 const overview=overviewUrl!==undefined?overviewOf(true):undefined;
 if(location.href!==href)return null;
 return {version:1,limit:'complete',stable:false,visibleSignIn:count(visibleSignIn),accountMenu:count(accountMenu),signedInControl:count(signedInControl),signatures,truncated:keys.length>limit,
  samples:[sample({visibleSignIn,accountMenu,signedInControl,bannerSignIn})],...(overview?{overview}:{})};
 }
}
