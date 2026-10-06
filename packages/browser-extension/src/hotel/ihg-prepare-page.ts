import {ihgHiddenReasons,ihgSignOutControls,ihgSignOutMenus,validIhgSignOutTopology,validIhgSignOutStructure,type IhgHiddenReason,type IhgSignOutControl,type IhgSignOutMenu,type IhgSignOutTopology,type IhgHiddenTarget,type IhgSignOutStructure,type IhgStructureNode,type IhgStructureControl,type IhgStructureSelector,type IhgStructureExact,type IhgStructureReason,type IhgStructureLabelShape,type IhgStructureRenderClass} from './ihg-prepare-protocol.js';

export type IhgSignOutPageMode='inspect'|'expand'|'click';
// v3 `topology` is present exactly on an `inspected` result of `inspect` mode.
// v4 `structure` is a key only when requested (inspect only): an object on
// `inspected`, null on a refusal.
export interface IhgSignOutPageResult {state:'inspected'|'expanded'|'clicked'|'challenge'|'access-denied'|'site-changed';control:IhgSignOutControl|null;menu:IhgSignOutMenu|null;hiddenReason:IhgHiddenReason|null;topology:IhgSignOutTopology|null;structure?:IhgSignOutStructure|null}
export function validIhgSignOutPageResult(value:unknown,mode?:IhgSignOutPageMode,structure=false):value is IhgSignOutPageResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>,{state,control,menu,hiddenReason,topology}=record;
 if(structure&&mode!=='inspect')return false;
 if(Object.keys(record).sort().join(',')!==(structure?'control,hiddenReason,menu,state,structure,topology':'control,hiddenReason,menu,state,topology'))return false;
 if(structure&&(state==='inspected'?!validIhgSignOutStructure(record.structure):record.structure!==null))return false;
 // Inspect mode's inspected result needs it; expand/click results never carry it.
 const topologyOk=state!=='inspected'||mode==='expand'||mode==='click'?topology===null:mode==='inspect'?validIhgSignOutTopology(topology):topology===null||validIhgSignOutTopology(topology);
 if(!topologyOk)return false;
 if(['challenge','access-denied','site-changed'].includes(String(state)))return control===null&&menu===null&&hiddenReason===null;
 if(!['inspected','expanded','clicked'].includes(String(state))||mode!==undefined&&(state==='expanded'&&mode!=='expand'||state==='clicked'&&mode!=='click'))return false;
 if(!ihgSignOutControls.includes(control as IhgSignOutControl)||!ihgSignOutMenus.includes(menu as IhgSignOutMenu))return false;
 if(state==='clicked'&&control!=='one'||state==='expanded'&&menu!=='one')return false;
 return control==='hidden-only'?ihgHiddenReasons.includes(hiddenReason as IhgHiddenReason):hiddenReason===null;
}

// Serialized alone (ISOLATED world) into one pinned, verified IHG document. It
// classifies the site's own sign-out control and acts at most once per injection.
// No text, attribute, URL or exception leaves this function.
// - A control is `a`, `button`, `[role=button]` or `[role=link]` whose present
//   names (aria-label, text, title) include exactly "Sign out" or "Log out".
//   Every present name must be that exact wording: broader wording (all devices,
//   all sessions, everywhere, also on a descendant's aria-label/title) or any
//   disagreeing name makes it `unsafe`, as does aria-labelledby, a form, a
//   disabled state, an anchor without a credential-free https://www.ihg.com URL
//   (v7: except IHG's hooked header `a.login-signout` with an exact no-op href),
//   a non-self per-anchor/base target, or `download`.
// - Visible exact wording outside any control is `unsafe` (not a control).
// - `hidden-only`: a match exists but none is visible; `hiddenReason` names why
//   the first hidden match is hidden.
// - `menu` classifies visible expanders linked to a hidden eligible control: an
//   element whose aria-controls region contains it, the element named by the
//   aria-labelledby of its `role=menu` ancestor, or the direct <summary> of its
//   closed <details>. Only a native <button> with aria-expanded="false" (not
//   disabled, not in or bound to a form, not in a link) or such a <summary> is
//   safe; any other linked visible element makes it `unsafe`.
// Modes: `inspect` never clicks. `click` clicks only a `one` control, once, and
// never opens a menu. `expand` never clicks a sign-out control: only for
// `hidden-only` with menu `one` it clicks that expander once, then reads (without
// clicking) for up to 2 s until exactly one control is visible.
export async function ihgSignOutPage(href:string,mode:IhgSignOutPageMode,structure=false):Promise<IhgSignOutPageResult> {
 const fail=(state:'challenge'|'access-denied'|'site-changed'):IhgSignOutPageResult=>({state,control:null,menu:null,hiddenReason:null,topology:null,...(structure?{structure:null}:{})});
 // Once the native sign-out click starts, no reply may claim it did not happen.
 let signOutAttempted=false;
 try{
  const pinned=()=>location.origin==='https://www.ihg.com'&&location.href===href;
  if(!pinned()||(mode!=='inspect'&&mode!=='expand'&&mode!=='click'))return fail('site-changed');
  const visible=(element:Element)=>{
   if(!element.isConnected||element.getClientRects().length===0||element.closest('[aria-hidden="true"],[inert],[hidden]'))return false;
   const style=getComputedStyle(element);return style.visibility!=='hidden'&&style.display!=='none';
  };
  const notice=(pattern:RegExp)=>[...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&pattern.test((element.textContent??'').trim()));
  if(notice(/^(?:access denied|forbidden)(?:\b|$)/i))return fail('access-denied');
  if(notice(/^(?:verify (?:your identity|you are human)|verification required|enter (?:the )?(?:verification|security) code)(?:\b|$)/i)||
   [...document.querySelectorAll('iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"]')].some(visible))return fail('challenge');
  const normal=(value:string|null)=>(value??'').replace(/\s+/g,' ').trim(),ids=(value:string|null)=>normal(value).split(' ').filter(id=>id!=='');
  const exact=/^(?:sign out|log out)$/i,broad=/\b(?:all devices|every device|other devices|all sessions|everywhere)\b/i;
  const selector='a,button,[role="button"],[role="link"]';
  const names=(element:Element)=>[element.hasAttribute('aria-label')?normal(element.getAttribute('aria-label')):'',normal(element.textContent),element.hasAttribute('title')?normal(element.getAttribute('title')):''].filter(name=>name!=='');
  // v6: the same decisions in the same order; an unsafe answer also names the
  // first failing check (a finite reason, never a value) for the structure read.
  const classify=(element:Element,baseTarget:string|null):{kind:'eligible'|'unsafe';reason:IhgStructureReason|null}|null=>{
   const present=names(element);
   if(!present.some(name=>exact.test(name)))return null;
   const unsafe=(reason:IhgStructureReason)=>({kind:'unsafe' as const,reason});
   if(present.some(name=>broad.test(name)))return unsafe('name-broad');
   if(present.some(name=>!exact.test(name)))return unsafe('name-conflict');
   if(element.hasAttribute('aria-labelledby'))return unsafe('aria-labelledby');
   // An outer exact label cannot hide a broader-scope name on a descendant.
   if([...element.querySelectorAll('[aria-label],[title]')].some(child=>[child.getAttribute('aria-label'),child.getAttribute('title')].some(value=>broad.test(normal(value)))))return unsafe('descendant-broad');
   if(element.closest('form')||element.hasAttribute('form'))return unsafe('form-associated');
   if(element.hasAttribute('disabled')||element.getAttribute('aria-disabled')==='true')return unsafe('disabled');
   if(element.matches('a')){
    const raw=element.getAttribute('href');if(raw===null)return unsafe('href-missing');
    // v7: IHG's own observed header sign-out (`a.login-signout`, live `href`
    // `javascript:void(0)`) is a script-handled control. Only that hooked anchor,
    // inside a header/banner visible to this scan, with exactly the no-op
    // `javascript:void(0)` / `javascript:;` spelling, skips the URL checks; nothing
    // is evaluated, and every other check (names, form, disabled, target,
    // download) still applies. Any other link still needs a credential-free
    // https://www.ihg.com URL.
    const nativeNoop=element.classList.contains('login-signout')&&/^javascript:\s*(?:void\s*\(\s*0\s*\)\s*;?|;)\s*$/i.test(raw.trim())&&
     [...document.querySelectorAll('header,[role="banner"]')].some(root=>root.contains(element)&&visible(root));
    if(!nativeNoop){let url:URL;try{url=new URL(raw,document.baseURI);}catch{return unsafe('href-invalid');}
     if(url.protocol!=='https:')return unsafe('href-scheme');if(url.origin!=='https://www.ihg.com')return unsafe('href-origin');if(url.username||url.password)return unsafe('href-userinfo');}
    const target=element.getAttribute('target')??baseTarget;if(target!==null&&target!==''&&target.toLowerCase()!=='_self')return unsafe('target-other');
    if(element.hasAttribute('download'))return unsafe('download');
   }
   return {kind:'eligible',reason:null};
  };
  const reason=(element:Element):IhgHiddenReason=>{
   if(element.closest('[inert]'))return 'inert';
   if(element.closest('[aria-hidden="true"]'))return 'aria-hidden';
   if(element.closest('[hidden]'))return 'hidden-attr';
   const style=getComputedStyle(element);return style.visibility==='hidden'||style.display==='none'?'style':'no-rects';
  };
  const safeExpander=(element:Element)=>{
   if(element.closest('form,a')||element.hasAttribute('form')||element.querySelector(selector)||names(element).some(name=>exact.test(name)||broad.test(name)))return false;
   if(element.matches('summary')){const details=element.parentElement;return !!details&&details.matches('details:not([open])')&&[...details.children].find(child=>child.matches('summary'))===element;}
   return element.matches('button')&&element.getAttribute('aria-expanded')==='false'&&!element.hasAttribute('disabled')&&element.getAttribute('aria-disabled')!=='true';
  };
  const scan=()=>{
   const baseTarget=document.querySelector('base[target]')?.getAttribute('target')??null;
   const matched=[...document.querySelectorAll(selector)].map(element=>({element,kind:classify(element,baseTarget)?.kind??null})).filter(entry=>entry.kind!==null);
   // Count the outermost matching control only (a matching control nested in another).
   const outer=matched.filter(entry=>!matched.some(other=>other!==entry&&other.element.contains(entry.element)));
   const texts=[...document.querySelectorAll('body *')].filter(element=>!element.children.length&&!element.closest(selector)&&exact.test(normal(element.textContent)));
   const shown=outer.filter(entry=>visible(entry.element)),eligible=shown.filter(entry=>entry.kind==='eligible');
   const unsafeControl=shown.some(entry=>entry.kind==='unsafe'),unsafeText=texts.some(visible);
   const control:IhgSignOutControl=unsafeControl||unsafeText?'unsafe':eligible.length>1?'many':eligible.length===1?'one':outer.length||texts.length?'hidden-only':'none';
   const unsafeSources:IhgSignOutStructure['unsafeSources']=unsafeControl&&unsafeText?'both':unsafeControl?'control':unsafeText?'plain-text':'none';
   const hidden=[...outer.map(entry=>entry.element),...texts].filter(element=>!visible(element));
   const targets=outer.filter(entry=>entry.kind==='eligible'&&!visible(entry.element)).map(entry=>entry.element),linked=new Set<Element>();
   if(targets.length){
    const controllers=[...document.querySelectorAll('[aria-controls]')];
    for(const target of targets){
     for(const element of controllers)if(ids(element.getAttribute('aria-controls')).some(id=>document.getElementById(id)?.contains(target)))linked.add(element);
     for(const id of ids(target.closest('[role="menu"]')?.getAttribute('aria-labelledby')??null)){const element=document.getElementById(id);if(element)linked.add(element);}
     const details=target.closest('details:not([open])'),summary=details?[...details.children].find(child=>child.matches('summary')):undefined;
     if(summary&&!summary.contains(target))linked.add(summary);
    }
   }
   const expanders=[...linked].filter(visible);
   const menu:IhgSignOutMenu=!expanders.length?'none':expanders.some(element=>!safeExpander(element))?'unsafe':expanders.length>1?'many':'one';
   return {control,menu,hiddenReason:control==='hidden-only'?reason(hidden[0]!):null,target:control==='one'?eligible[0]!.element:null,expander:menu==='one'?expanders[0]!:null,hiddenEligible:targets,unsafeSources};
  };
  const report=(state:'inspected'|'expanded'|'clicked',value:{control:IhgSignOutControl;menu:IhgSignOutMenu;hiddenReason:IhgHiddenReason|null},topology:IhgSignOutTopology|null=null):IhgSignOutPageResult=>({state,control:value.control,menu:value.menu,hiddenReason:value.hiddenReason,topology});
  // v3, inspect only: finite topology of at most two eligible hidden controls. It
  // reads computed style, tag/role categories and a few fixed ARIA states; it never
  // returns text, IDs, classes, HTML or URLs, and never clicks or focuses.
  const topology=(hiddenEligible:Element[]):IhgSignOutTopology=>{
   const count=(value:number)=>value===0?'none' as const:value===1?'one' as const:'many' as const;
   const scanLimit=500;let truncated=hiddenEligible.length>2;
   const bounded=(selector:string)=>{const all=[...document.querySelectorAll(selector)];if(all.length>scanLimit)truncated=true;return all.slice(0,scanLimit);};
   const controllers=bounded('[aria-controls]'),owners=bounded('[aria-owns]');
   const roleClass=(element:Element)=>{const role=(element.getAttribute('role')??'').trim().toLowerCase();
    if(role==='menu'||role==='menubar')return 'menu' as const;if(role==='list'||role==='listbox'||!role&&element.matches('ul,ol'))return 'list' as const;
    if(role==='dialog'||role==='alertdialog'||!role&&element.matches('dialog'))return 'dialog' as const;if(role==='navigation'||!role&&element.matches('nav'))return 'navigation' as const;return role?'other' as const:'none' as const;};
   const describe=(target:Element):IhgHiddenTarget=>{
    const none={ariaControls:'none',ariaOwns:'none',menuLabelledby:'none',details:'none',sibling:'none'} as const;
    let container:Element|null=null,cause:'display-none'|'visibility'|'closed-details'='display-none',depth=0;
    for(let element=target.parentElement,level=1;element&&level<=6;element=element.parentElement,level++){
     if(element.matches('details:not([open])')&&![...element.children].some(child=>child.matches('summary')&&child.contains(target))){container=element;cause='closed-details';depth=level;break;}
     const style=getComputedStyle(element);
     if(style.display==='none'){container=element;cause='display-none';depth=level;break;}
     if(style.visibility==='hidden'||style.visibility==='collapse'){container=element;cause='visibility';depth=level;break;}
    }
    if(!container)return {reason:reason(target),ancestor:{depth:'beyond',cause:'none-found',role:'none',header:false,nav:false},relations:{...none},candidate:null};
    // The chain from the target up to the hiding container: a relation must point into it.
    const chain=new Set<Element>();for(let element:Element|null=target;element;element=element.parentElement){chain.add(element);if(element===container)break;}
    const related={ariaControls:new Set<Element>(),ariaOwns:new Set<Element>(),menuLabelledby:new Set<Element>(),details:new Set<Element>(),sibling:new Set<Element>()};
    const points=(element:Element,attribute:string)=>ids(element.getAttribute(attribute)).some(id=>{const referenced=document.getElementById(id);return !!referenced&&chain.has(referenced);});
    for(const element of controllers)if(visible(element)&&points(element,'aria-controls'))related.ariaControls.add(element);
    for(const element of owners)if(visible(element)&&points(element,'aria-owns'))related.ariaOwns.add(element);
    for(const element of chain)if(element.matches('[role="menu"]'))for(const id of ids(element.getAttribute('aria-labelledby'))){const label=document.getElementById(id);if(label&&visible(label))related.menuLabelledby.add(label);}
    for(const element of chain)if(element.matches('details:not([open])')){const summary=[...element.children].find(child=>child.matches('summary'));if(summary&&!summary.contains(target)&&visible(summary))related.details.add(summary);}
    for(const sibling of container.parentElement?[...container.parentElement.children]:[])if(sibling!==container&&sibling.matches('button,summary,[role="button"]')&&visible(sibling))related.sibling.add(sibling);
    const all=new Set<Element>([...related.ariaControls,...related.ariaOwns,...related.menuLabelledby,...related.details,...related.sibling]);
    let candidate:IhgHiddenTarget['candidate']=null;
    if(all.size===1){
     const element=[...all][0]!,expanded=element.getAttribute('aria-expanded'),popup=element.getAttribute('aria-haspopup');
     candidate={kind:element.matches('button')?'button':element.matches('summary')?'summary':element.matches('[role="button"]')?'role-button':'other',
      expanded:expanded===null?'absent':expanded==='true'||expanded==='false'?expanded:'other',haspopup:popup===null?'absent':popup==='menu'||popup==='true'?popup:'other',safeExpander:safeExpander(element)};
    }
    return {reason:reason(target),ancestor:{depth:String(depth) as IhgHiddenTarget['ancestor']['depth'],cause,role:roleClass(container),header:!!container.closest('header,[role="banner"]'),nav:!!container.closest('nav,[role="navigation"]')},
     relations:{ariaControls:count(related.ariaControls.size),ariaOwns:count(related.ariaOwns.size),menuLabelledby:count(related.menuLabelledby.size),details:count(related.details.size),sibling:count(related.sibling.size)},candidate};
   };
   return {eligibleHidden:count(hiddenEligible.length),truncated,targets:hiddenEligible.slice(0,2).map(describe)};
  };
  // v4, inspect only and only when requested: one bounded structural observation
  // of the header around the first eligible hidden control. Read-only: no hover,
  // focus, dispatch or click. Text leaves only as a fixed public vocabulary term.
  // v2 adds `exactControls` (see the protocol) so an account-reader conflict can
  // be located even when no hidden sign-out target exists.
  const observe=(hiddenEligible:Element[],unsafeSources:IhgSignOutStructure['unsafeSources']):IhgSignOutStructure=>{
   const limits={chain:13,controls:40,selectors:20,selector:160,classes:12,refs:4,exact:8,bytes:16384,rules:20000};
   // Repeated literally from `ihgStructureToken` (this function is serialized alone).
   const token=(value:string|null|undefined):value is string=>typeof value==='string'&&/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(value)&&!/\d{4,}|[0-9a-f]{8}-?[0-9a-f]{4}|(?:account|member|user|email|token|session|nonce|uid|guid)[-_]?[a-z]*\d/i.test(value)&&!(/[0-9a-f]{12,}/i.test(value)&&/\d/.test(value));
   const keyword=(value:string)=>/^[a-z-]{1,24}$/.test(value)?value:'other';
   const state=(value:string|null,known:readonly string[])=>value===null?'absent':known.includes(value)?value:'other';
   // One node's fixed fields; a token failing the filter is dropped and counted.
   const finish=(element:Element):IhgStructureNode=>{
    let omitted=0;const keep=(value:string|null)=>{if(value===null||value==='')return null;if(token(value))return value;omitted++;return null;};
    const list=(value:string|null,max:number)=>{const out:string[]=[];for(const part of normal(value).split(' ').filter(Boolean)){if(!token(part)){omitted++;continue;}if(!out.includes(part)&&out.length<max)out.push(part);}return out;};
    const style=getComputedStyle(element),opacity=style.opacity===''?1:Number(style.opacity),role=(element.getAttribute('role')??'').trim().toLowerCase();
    const id=keep(element.getAttribute('id')),classes=list(element.getAttribute('class'),limits.classes),testId=keep(element.getAttribute('data-testid')??element.getAttribute('data-qa'));
    const controls=list(element.getAttribute('aria-controls'),limits.refs),owns=list(element.getAttribute('aria-owns'),limits.refs),labelledby=list(element.getAttribute('aria-labelledby'),limits.refs);
    return {tag:/^[a-z][a-z0-9-]{0,31}$/.test(element.localName)?element.localName:'other',role:role&&/^[a-z-]{1,32}$/.test(role)?role:null,id,classes,testId,omitted:Math.min(1000,omitted),
     expanded:state(element.getAttribute('aria-expanded'),['true','false']) as IhgStructureNode['expanded'],haspopup:state(element.getAttribute('aria-haspopup'),['true','false','menu','listbox','dialog']) as IhgStructureNode['haspopup'],
     ariaHidden:state(element.getAttribute('aria-hidden'),['true','false']) as IhgStructureNode['ariaHidden'],controls,owns,labelledby,
     hidden:element.hasAttribute('hidden'),inert:element.hasAttribute('inert'),display:keyword(style.display),visibility:keyword(style.visibility),position:keyword(style.position),
     opacity:Number.isFinite(opacity)&&opacity>=0&&opacity<=1?String(Math.round(opacity*1000)/1000).replace(/^0(?=\.)/,''):'1',pointerEvents:keyword(style.pointerEvents),
     index:element.parentElement?Math.min(10000,[...element.parentElement.children].indexOf(element)):0};
   };
   const vocabulary=['sign in','sign out','log in','log out','account','my account','account menu','menu','main menu','open menu','close menu','profile','rewards','close'];
   const label=(element:Element):IhgStructureControl['label']=>{
    const raw=normal(element.getAttribute('aria-label')||element.textContent||element.getAttribute('title')).toLowerCase();
    return !raw?'empty':vocabulary.includes(raw)?raw as IhgStructureControl['label']:'text';
   };
   const target=hiddenEligible[0];
   const rootOf=(element:Element|undefined)=>element?.closest('header,[role="banner"]')??[...document.querySelectorAll('header,[role="banner"]')].find(visible)??null;
   const root=rootOf(target);
   const chainElements:Element[]=[];let chainTruncated=false;
   if(target){for(let element:Element|null=target;element;element=element.parentElement){if(chainElements.length>=limits.chain){chainTruncated=true;break;}chainElements.push(element);if(element===root)break;}if(root&&!chainElements.includes(root))chainTruncated=true;}
   const chain=chainElements.map(finish);
   const nearest=(element:Element)=>{for(let current=element.parentElement;current;current=current.parentElement){const index=chainElements.indexOf(current);if(index>=0)return index;}return null;};
   const interactive=root?[...root.querySelectorAll('a,button,[role="button"],[role="menuitem"],summary,[tabindex]')].filter(visible):[];
   const controls=interactive.slice(0,limits.controls).map(element=>({node:finish(element),label:label(element),chainAncestor:nearest(element)}));
   // CSS evidence: same-origin rules whose selector, with the pseudo-classes
   // removed, matches a chain node. Nothing is hovered or focused to test it.
   const pseudo=/:(focus-within|focus-visible|hover|focus)(?![\w-])/g,properties=['display','visibility','opacity','pointer-events','max-height','height','transform','clip','clip-path'];
   const selectors:IhgStructureSelector[]=[];let readable=0,unreadable=0,cssTruncated=false,rules=0;
   // Rules are duck-typed: a style rule has a selector and a style; a grouping
   // rule (media, supports, layer) only nested rules. Nested style rules are skipped.
   const visit=(list:ArrayLike<CSSRule>)=>{
    for(const rule of Array.from(list)){
     if(++rules>limits.rules){cssTruncated=true;return;}
     const styleRule=rule as Partial<CSSStyleRule>,nested=(rule as Partial<CSSGroupingRule>).cssRules;
     if(typeof styleRule.selectorText!=='string'||!styleRule.style){if(nested)visit(nested);continue;}
     const declared=styleRule.style,set=properties.filter(property=>declared.getPropertyValue(property)!=='') as IhgStructureSelector['properties'];
     for(const part of styleRule.selectorText.split(',').map(value=>value.trim())){
      const found=part.match(pseudo);if(!found)continue;
      const base=part.replace(pseudo,'').trim();if(!base||/^[>+~\s]*$/.test(base))continue;
      let index=-1;try{index=chainElements.findIndex(element=>element.matches(base));}catch{continue;}
      if(index<0)continue;
      if(part.length>limits.selector||!/^[A-Za-z0-9_.# :>+~*-]+$/.test(part)||!part.split(/[.# :>+~*]+/).filter(Boolean).every(token)){cssTruncated=true;continue;}
      if(selectors.length>=limits.selectors){cssTruncated=true;return;}
      selectors.push({selector:part,pseudo:found[0]!.slice(1) as IhgStructureSelector['pseudo'],chainIndex:index,match:'base-only',properties:set});
     }
    }
   };
   // A cross-origin sheet throws on `cssRules` and is only counted.
   if(chainElements.length)for(const sheet of Array.from(document.styleSheets)){let list:CSSRuleList;try{list=sheet.cssRules;}catch{unreadable++;continue;}if(!list){unreadable++;continue;}readable++;visit(list);if(rules>limits.rules)break;}
   // v2: a deliberately page-wide diagnostic locator: every visible element with
   // an exact Sign In / sign-out name (the pre-v13 account rule, including visible
   // leaf sign-out text), anywhere in the document. Since account v13 the reader
   // itself counts only hooked header anchors. The label is the matched rule.
   const readerVisible=(element:Element)=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
   const readerName=(element:Element)=>(element.getAttribute('aria-label')??element.textContent??'').replace(/\s+/g,' ').trim();
   const readerNodes=[...document.querySelectorAll('a,button,[role="button"],[role="link"]')].filter(readerVisible);
   const found:{element:Element;label:'sign in'|'sign out';leaf:boolean}[]=[];
   for(const element of readerNodes){
    if(/^(?:sign out|log out)$/i.test(readerName(element)))found.push({element,label:'sign out',leaf:false});
    else if(/^sign in(?: \/ join for free)?$/i.test(readerName(element)))found.push({element,label:'sign in',leaf:false});
   }
   for(const element of [...document.querySelectorAll('body *')])
    if(!element.children.length&&readerVisible(element)&&/^(?:sign out|log out)$/i.test((element.textContent??'').trim())&&!found.some(entry=>entry.element.contains(element)))found.push({element,label:'sign out',leaf:true});
   const landmarks:[string,IhgSignOutStructure['exactControls'][number]['landmark']][]=[['dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]','dialog'],['header,[role="banner"]','header'],['nav,[role="navigation"]','nav'],['main,[role="main"]','main'],['footer,[role="contentinfo"]','footer'],['aside,[role="complementary"]','aside'],['form','form']];
   // Any enclosing dialog wins (a login form inside a modal is `dialog`); otherwise the nearest landmark.
   const landmark=(element:Element)=>{
    if(element.closest(landmarks[0]![0]))return 'dialog' as const;
    for(let current:Element|null=element;current;current=current.parentElement){const node=current,match=landmarks.find(([selector])=>node.matches(selector));if(match)return match[1];}
    return 'none' as const;
   };
   // v3, sign-out entries only: how this scan classifies them (the first failing
   // check, from the production `classify`), a finite href category for an anchor
   // (never the value; nothing is evaluated) and the scan's own visibility.
   const baseTarget=document.querySelector('base[target]')?.getAttribute('target')??null;
   const classification=(element:Element,leaf:boolean):IhgStructureExact['classification']=>{
    const owner=leaf?element.closest(selector):element;
    if(!owner)return 'not-control';
    const read=classify(owner,baseTarget);
    return read===null?'not-matched':read.kind==='eligible'?'eligible':read.reason!;
   };
   const hrefKind=(element:Element):IhgStructureExact['hrefKind']=>{
    const raw=element.getAttribute('href');
    if(raw===null)return 'absent';
    const value=raw.trim();
    if(value==='')return 'empty';
    if(value.startsWith('#'))return 'hash';
    if(/^javascript:\s*(?:void\s*\(\s*0\s*\)\s*;?|;)\s*$/i.test(value))return 'javascript-noop';
    if(/^javascript:/i.test(value))return 'javascript-other';
    let url:URL;try{url=new URL(value,document.baseURI);}catch{return 'invalid';}
    if(url.protocol==='http:')return 'http';
    if(url.protocol!=='https:')return 'other-scheme';
    if(url.origin!=='https://www.ihg.com')return 'https-other-origin';
    return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)?'https-same-origin':'relative-same-origin';
   };
   const exactControls=found.slice(0,limits.exact).map(entry=>{
    const signOut=entry.label==='sign out',anchor=signOut&&!entry.leaf&&entry.element.matches('a');
    return {node:finish(entry.element),label:entry.label,leaf:entry.leaf,inHeaderRoot:!!root&&root.contains(entry.element),landmark:landmark(entry.element),
     classification:signOut?classification(entry.element,entry.leaf):null,hrefKind:anchor?hrefKind(entry.element):null,pageVisible:visible(entry.element)};
   });
   // v4/v6: the shape of IHG's own header Sign In anchor labels (at most two
   // visible `a.login-signin` inside a visible header/banner). Only its
   // aria-label, text and title are read, and only a finite shape leaves: `text`
   // for ordinary label wording (letters, spaces and / & ' ’ - + ® ™, at least one
   // letter, at most 80 characters), otherwise `other`. Since v6 no wording is
   // returned (the live DOM text also carried a hidden member name).
   const wording=(value:string|null):{shape:IhgStructureLabelShape}=>{
    if(value===null)return {shape:'absent'};
    if(value==='')return {shape:'empty'};
    const text=value.replace(/\s+/g,' ').trim();
    if(text==='')return {shape:'whitespace'};
    return {shape:text.length<=80&&/^[\p{L} /&'’+®™-]+$/u.test(text)&&/\p{L}/u.test(text)?'text':'other'};
   };
   const signinAnchors=[...document.querySelectorAll('a.login-signin')].filter(element=>visible(element)&&[...document.querySelectorAll('header,[role="banner"]')].some(header=>header.contains(element)&&visible(header)));
   // v5: what the browser renders for that anchor (`innerText`, whitespace-normalized),
   // as a finite class only; the rendered text itself never leaves, and nothing
   // here decides anything.
   const renderClass=(element:Element):IhgStructureRenderClass=>{
    const raw=(element as HTMLElement).innerText;
    if(typeof raw!=='string')return 'other';
    const text=raw.replace(/\s+/g,' ').trim();
    if(text==='')return 'empty';
    if(/^sign in(?: \/ join for free)?$/i.test(text))return 'sign-in';
    if(text.toLowerCase()==='sign in sign in')return 'repeated-sign-in';
    if(/^(?:sign out|log out)$/i.test(text))return 'sign-out';
    return 'other';
   };
   const signinLabels=signinAnchors.slice(0,2).map(element=>({ariaLabel:wording(element.getAttribute('aria-label')),text:wording(element.textContent),title:wording(element.getAttribute('title')),renderClass:renderClass(element)}));
   const result:IhgSignOutStructure={version:6,unsafeSources,signinLabels,signinTruncated:signinAnchors.length>2,target:target?'found':'none',header:root?'found':'none',chain,chainTruncated,controls,controlsTruncated:interactive.length>limits.controls,
    exactControls,exactTruncated:found.length>limits.exact,
    css:{readable:Math.min(readable,10000),unreadable:Math.min(unreadable,10000),selectors,truncated:cssTruncated},truncated:false};
   // Byte budget: drop controls, then selectors, then outer chain nodes, then the
   // last exact controls (each removal is marked; nothing is invented).
   const size=()=>new TextEncoder().encode(JSON.stringify(result)).byteLength;
   while(size()>limits.bytes){result.truncated=true;if(result.controls.length)result.controls.pop();else if(result.css.selectors.length)result.css.selectors.pop();else if(result.chain.length>1){result.chain.pop();result.chainTruncated=true;result.controls=result.controls.filter(entry=>entry.chainAncestor===null||entry.chainAncestor<result.chain.length);}else if(result.exactControls.length){result.exactControls.pop();result.exactTruncated=true;}else if(result.signinLabels.length){result.signinLabels.pop();result.signinTruncated=true;}else break;}
   return result;
  };
  let current=scan();
  if(mode==='inspect'){
   const read=topology(current.hiddenEligible),shape=structure?observe(current.hiddenEligible,current.unsafeSources):null;
   if(!pinned())return fail('site-changed');
   return {...report('inspected',current,read),...(structure?{structure:shape}:{})};
  }
  if(mode==='click'){
   if(!current.target)return report('inspected',current);
   if(!pinned())return fail('site-changed');
   signOutAttempted=true;
   Reflect.apply(HTMLElement.prototype.click,current.target,[]);
   return report('clicked',current);
  }
  if(current.control!=='hidden-only'||!current.expander)return report('inspected',current);
  if(!pinned())return fail('site-changed');
  Reflect.apply(HTMLElement.prototype.click,current.expander,[]);
  // Read only: the expander is never clicked again and no control is clicked here.
  const end=Date.now()+2000;
  for(;;){
   current=scan();if(!pinned())return fail('site-changed');
   if(current.control==='one'||Date.now()>=end)break;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  return {state:'expanded',control:current.control,menu:'one',hiddenReason:current.hiddenReason,topology:null};
 }catch{
  // A fixed, value-free rejection: the flow keeps `possible`. Expander errors stay
  // `site-changed` because the action covers only the sign-out control.
  if(signOutAttempted)throw new Error('ihg-sign-out-outcome-unknown');
  return fail('site-changed');
 }
}
