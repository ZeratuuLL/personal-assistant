import type {HyattGuestOperation} from './hyatt-public-price-protocol.js';
// Serialized alone in ISOLATED. At most two disclosure clicks; read counters, never edit.
export async function hyattPublicGuestsPage(href:string,adults:number,deadline:number):Promise<HyattGuestOperation> {
 const out:HyattGuestOperation={outcome:'unverified',reason:'context',opened:false,rooms:null,adults:null,children:null,rows:[]};
 const initialDocument=document;
 const privateText=/[\p{Cc}<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|worldofhyatt|confirmation|reservation|payment|receipt|checkout|recent|history|saved/iu;
 const safe=(value:unknown,max=160):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!privateText.test(value);
 // Only the observed public date button label may contain the otherwise private word checkout.
 const dateLabel=(element:Element,value:string,max=160)=>element.tagName==='BUTTON'&&value.length<=max&&/^Checkout Date\s+\S/i.test(value)&&safe(value.replace(/^Checkout Date\s+/i,''),max);
 const normalize=(value:string)=>value.normalize('NFKC').replace(/\s+/g,' ').trim();
 const excluded=new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','SELECT','TEXTAREA']);
 const parent=(element:Element):Element|null=>element.assignedSlot??element.parentElement??(element.parentNode instanceof ShadowRoot?element.parentNode.host:null);
 const under=(child:Element,ancestor:Element)=>{let node:Element|null=child;for(let steps=0;node&&steps<64;steps++,node=parent(node)){work();if(node===ancestor)return true;}return false;};
 const stop=(reason:'document'|'deadline'|'context'|'access-denied'|'challenge'|'rate-limited'):never=>{throw reason;};
 const guard=()=>{if(document!==initialDocument||location.origin!=='https://www.hyatt.com'||location.href!==href)stop('document');if(Date.now()>=deadline-1500)stop('deadline');};
 // Share checkpoints across nested loops; a node limit alone is not a time bound.
 let workUnits=0;const work=()=>{if(++workUnits%64===0)guard();};
 const documentBound=(element:Element)=>{if(element.ownerDocument!==initialDocument)stop('document');};
 const observedRoots=new Set<ShadowRoot>(),observation={childList:true,subtree:true,attributes:true,attributeFilter:['hidden','aria-hidden','class','style','role']};
 let observer:MutationObserver|null=null,dirty=false,observerWakes=0,waiter:(()=>void)|null=null,timer:ReturnType<typeof setTimeout>|undefined;
 const stopObserving=()=>{observer?.disconnect();observer=null;observedRoots.clear();dirty=false;};
 const consumeMutation=()=>{if(!observer||!dirty)return false;dirty=false;if(++observerWakes>=64)stopObserving();return true;};
 const pause=async()=>{
  guard();if(Date.now()+100>=deadline-1500)stop('deadline');
  if(!consumeMutation())await new Promise<void>(resolve=>{
   let settled=false;
   const finish=()=>{if(settled)return;settled=true;waiter=null;if(timer!==undefined){clearTimeout(timer);timer=undefined;}resolve();};
   waiter=finish;
   if(consumeMutation()){finish();return;}
   const scheduled=setTimeout(finish,100);if(settled)clearTimeout(scheduled);else timer=scheduled;
  });
  consumeMutation();guard();
 };
 const click=(element:Element,record:()=>void)=>{guard();if(!(element instanceof HTMLElement)||element.hasAttribute('disabled')||element.getAttribute('aria-disabled')==='true')return false;record();HTMLElement.prototype.click.call(element);return true;};
 function scan(){
  guard();const elements:Element[]=[],roots:ShadowRoot[]=[],pending:{node:Node;depth:number}[]=[{node:document.documentElement,depth:0}],seen=new Set<Node>();let steps=0;
  while(pending.length){work();const {node,depth}=pending.pop()!;if(!node||++steps>24000||seen.has(node))stop('context');if(steps%256===0)guard();seen.add(node);
   if(node.nodeType===1){const element=node as Element;elements.push(element);if(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','TEXTAREA'].includes(element.tagName))continue;const root=element.shadowRoot;if(root){if(depth>=32||root.host!==element)stop('context');roots.push(root);pending.push({node:root,depth:depth+1});}}
   let child=node.lastChild;while(child){work();if(pending.length>24000)stop('context');pending.push({node:child,depth});child=child.previousSibling;}
  }
  const authForms=new Set<Element>();
  for(const element of elements){work();if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(element.tagName))continue;const type=element.getAttribute('type')??'',auto=element.getAttribute('autocomplete')??'';
   if(['password','email'].includes(type.toLowerCase())||auto.length>256||auto.split(/\s+/).some(token=>{work();return /^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token);})){const form=(element as HTMLInputElement).form;if(form)authForms.add(form);const tree=element.getRootNode();if(tree instanceof ShadowRoot)authForms.add(tree.host);}
  }
  const visibility=new Map<Element,boolean>(),contexts=new Map<Element,boolean>();
  // Cache only local predicates. Each query still checks its own rectangle and
  // walks its complete composed-parent chain with the original 64-level limit.
  const localVisibility=new Map<Element,boolean>(),localContexts=new Map<Element,boolean>();
  const publicNode=(element:Element):boolean=>{
   if(localContexts.has(element))return localContexts.get(element)!;
   const classes=element.getAttribute('class')??'';let ok=true;
   if(classes.length>2048||/(?:^|[\s_-])(?:account|profile|auth|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes)||element.tagName.includes('-')&&privateText.test(element.tagName)||authForms.has(element)||['NAV','FOOTER'].includes(element.tagName))ok=false;
   if(ok){const formId=element.getAttribute('form');if(formId&&[...authForms].some(form=>{work();return form.id===formId;}))ok=false;}
   if(ok)for(const key of ['id','name','role','data-testid','aria-label','autocomplete',...(element.tagName==='FORM'?['action']:[])]){work();const value=element.getAttribute(key);if(value&&(value.length>512||privateText.test(value)&&!(key==='aria-label'&&dateLabel(element,value)))){ok=false;break;}}
   localContexts.set(element,ok);return ok;
  };
  const context=(element:Element):boolean=>{
   work();if(contexts.has(element))return contexts.get(element)!;
   let current:Element|null=element,steps=0,ok=true;
   while(current){work();if(++steps>64)stop('context');if(!publicNode(current)){ok=false;break;}current=parent(current);}
   contexts.set(element,ok);return ok;
  };
  for(const root of roots){work();if(observer&&!observedRoots.has(root)&&context(root.host)){observer.observe(root,observation);observedRoots.add(root);if(observedRoots.size>=1024)stopObserving();}}
  const visible=(element:Element):boolean=>{
   work();if(visibility.has(element))return visibility.get(element)!;let current:Element|null=element,steps=0,ok=element.getClientRects().length>0;
   while(ok&&current){work();if(++steps>64)stop('context');let allowed=localVisibility.get(current);
    if(allowed===undefined){const style=getComputedStyle(current);allowed=!current.hasAttribute('hidden')&&current.getAttribute('aria-hidden')!=='true'&&style.display!=='none'&&style.visibility!=='hidden'&&style.visibility!=='collapse'&&style.opacity!=='0';localVisibility.set(current,allowed);}
    if(!allowed)ok=false;current=parent(current);
   }visibility.set(element,ok);return ok;
  };
  const rendered=(element:Element,max=160,selectedOption=false):string|null=>{
   if(!context(element)||!selectedOption&&!visible(element))return null;
   const pending:Node[]=[element],seen=new Set<Node>();let raw='',steps=0;
   while(pending.length){work();const node=pending.pop()!;if(++steps>256||seen.has(node))return null;seen.add(node);
    if(node.nodeType===1){const child=node as Element;if(excluded.has(child.tagName)||!context(child)||!selectedOption&&!visible(child))continue;if(child.shadowRoot){if(child.shadowRoot.host!==child)return null;pending.push(child.shadowRoot);}}
    if(node.nodeType===3){raw+=(node.nodeValue??'')+' ';if(raw.length>2048)return null;}
    let child=node.lastChild;while(child){work();if(pending.length>256)return null;pending.push(child);child=child.previousSibling;}
   }const text=normalize(raw);return safe(text,max)||dateLabel(element,text,max)?text:null;
  };
  const label=(element:Element,max=160):string|null=>{if(!visible(element)||!context(element))return null;for(const key of ['aria-label','title']){const value=element.getAttribute(key);if(value?.trim())return safe(value,max)||dateLabel(element,value,max)?normalize(value):null;}return rendered(element,max);};
  const publicElements=elements.filter(element=>visible(element)&&context(element));
  for(const element of publicElements){work();if(!/^H[1-6]$/.test(element.tagName)&&element.getAttribute('role')!=='alert')continue;const text=label(element,240)??'';if(/^(?:access denied|request blocked|forbidden)/i.test(text))stop('access-denied');if(/^(?:verify you are human|security check|checking your browser)/i.test(text))stop('challenge');if(/^(?:too many requests|rate limit)/i.test(text))stop('rate-limited');}
  guard();return {elements:publicElements,visible,context,rendered,label};
 }

 type Kind='rooms'|'adults'|'children';
 const kind=(text:string|null):Kind|null=>text&&/^Rooms?$/i.test(text)?'rooms':text&&/^(?:Adults?|Adults Per Room)$/i.test(text)?'adults':text&&/^(?:Children|Child|Kids?)$/i.test(text)?'children':null;
 const names={rooms:'Rooms',adults:'Adults',children:'Children'};
 const integer=(value:string|null):number|null=>value!==null&&/^(?:0|[1-9]|1[0-6])$/.test(value.trim())?Number(value.trim()):null;
 const controls=(s:ReturnType<typeof scan>)=>s.elements.filter(e=>{work();return (e.tagName==='BUTTON'||e.getAttribute('role')==='button')&&/^Rooms\s*&\s*Guests(?=\s|[1-9]|$)/i.test(s.label(e,256)??'');});
 const controlledRefs=(control:Element)=>{const refs=[control.getAttribute('aria-controls'),control.getAttribute('aria-owns')].filter((x):x is string=>!!x&&x.length<=256).flatMap(x=>x.split(/\s+/));if(refs.length>8)stop('context');return refs;};
 const contexts=(s:ReturnType<typeof scan>,refs:string[])=>{
  const candidates=s.elements.filter(e=>{work();return e.getAttribute('role')==='dialog'||e.tagName==='DIALOG'||!!e.id&&refs.includes(e.id)||e.getAttribute('role')==='group'&&/^Rooms\s*&\s*Guests$/i.test(s.label(e)??'');});
  if(candidates.length>32)stop('context');return candidates;
 };
 // The editor is proved by co-located public controls, never by the nested button's ID.
 type Editor={scope:Element;destination:Element;checkin:Element;checkout:Element;update:Element};
 const button=(e:Element)=>{work();return e.tagName==='BUTTON'||e.getAttribute('role')==='button';};
 const destination=(s:ReturnType<typeof scan>,e:Element)=>{
  work();if(!(e instanceof HTMLInputElement)||e.type!=='text'||e.getAttribute('role')!=='combobox'||e.id!=='search-term'&&e.getAttribute('name')!=='search-term')return false;
  let text=s.label(e)??e.getAttribute('placeholder');
  if(!text){const labels=[...(e.labels??[])].filter(label=>s.context(label)&&s.visible(label));if(labels.length===1)text=s.rendered(labels[0]!);}
  return typeof text==='string'&&safe(text)&&normalize(text)==='City, Address, Landmark, Airport, Hotel';
 };
 const editor=(s:ReturnType<typeof scan>,control:Element):Editor|'ambiguous'|null=>{
  let scope=parent(control);
  for(let depth=0;scope&&depth<12;depth++,scope=parent(scope)){
   work();if(['BODY','HTML'].includes(scope.tagName))break;
   if(!s.context(scope)||!s.visible(scope))continue;
   const inside=s.elements.filter(e=>under(e,scope!));if(inside.length>512)break;
   const destinations=inside.filter(e=>destination(s,e)),buttons=inside.filter(button);
   const checkins=buttons.filter(e=>/^Check-in Date\s+\S/i.test(s.label(e)??''));
   const checkouts=buttons.filter(e=>/^Checkout Date\s+\S/i.test(s.label(e)??''));
   const updates=buttons.filter(e=>s.label(e)==='Update Search');
   if(destinations.length&&checkins.length&&checkouts.length&&updates.length&&[destinations,checkins,checkouts,updates].some(list=>list.length>1))return 'ambiguous';
   if(destinations.length===1&&checkins.length===1&&checkouts.length===1&&updates.length===1)return {scope,destination:destinations[0]!,checkin:checkins[0]!,checkout:checkouts[0]!,update:updates[0]!};
  }
  return null;
 };
 const sameEditor=(a:Editor,b:Editor|'ambiguous'|null)=>b!==null&&b!=='ambiguous'&&a.scope===b.scope&&a.destination===b.destination&&a.checkin===b.checkin&&a.checkout===b.checkout&&a.update===b.update;
 const newlyVisible=(s:ReturnType<typeof scan>,refs:string[],prior:Set<Element>)=>{
  const candidates=contexts(s,refs).filter(e=>!prior.has(e));
  return candidates.filter(e=>!candidates.some(other=>other!==e&&under(e,other)));
 };
 const unverified=(reason:HyattGuestOperation['reason'])=>{out.outcome='unverified';out.reason=reason;return out;};
 const associatedKinds=(s:ReturnType<typeof scan>,element:Element,within:Element):{keys:Kind[];ambiguous:boolean}=>{
  const identities=new Set<Kind>();let ambiguous=false;
  const add=(text:string|null)=>{const identity=text&&safe(text)?kind(normalize(text)):null;if(identity)identities.add(identity);};
  // These provider-specific identities apply only to native number inputs already
  // admitted to this public counter scope. No other name, type or ID is inferred.
  if(element instanceof HTMLInputElement&&element.getAttribute('type')?.toLowerCase()==='number'){
   const name=element.getAttribute('name');if(name==='num-rooms')identities.add('rooms');else if(name==='num-adults')identities.add('adults');else if(name==='num-children')identities.add('children');
  }
  for(const attribute of ['aria-label','title'])add(element.getAttribute(attribute));
  add(s.rendered(element));
  const references=element.getAttribute('aria-labelledby');
  if(references){
   const ids=references.length<=256?references.trim().split(/\s+/):[];
   if(!ids.length||ids.length>8)ambiguous=true;
   else for(const id of ids){const matches=s.elements.filter(e=>{work();return e.id===id&&under(e,within);});if(matches.length>1)ambiguous=true;for(const match of matches.slice(0,8))add(s.rendered(match));}
  }
  if(element instanceof HTMLInputElement){
   const labels=element.labels;
   if(labels&&labels.length>8)ambiguous=true;
   else for(const label of [...(labels??[])])if(s.context(label)&&s.visible(label)&&under(label,within))add(s.rendered(label));
  }
  return {keys:[...identities],ambiguous:ambiguous||identities.size>1};
 };
 function counters(s:ReturnType<typeof scan>,within:Element):void {
  const inside=s.elements.filter(element=>under(element,within)),conflicting=new Set<Kind>();
  const found=new Map<Kind,Map<Element,{value:number|null;source:HyattGuestOperation['rows'][number]['source']}>>();
  const put=(key:Kind,element:Element,value:number|null,source:HyattGuestOperation['rows'][number]['source'])=>{if(!found.has(key))found.set(key,new Map());found.get(key)!.set(element,{value,source});};
  for(const element of inside){
   work();if(!(element instanceof HTMLInputElement&&element.getAttribute('type')?.toLowerCase()==='number')&&element.getAttribute('role')!=='spinbutton')continue;
   const identity=associatedKinds(s,element,within);if(identity.ambiguous){for(const key of identity.keys)conflicting.add(key);continue;}const key=identity.keys[0];if(!key)continue;
   if(element instanceof HTMLInputElement&&element.getAttribute('type')?.toLowerCase()==='number'){
    // This is the only value read, after public context and unambiguous counter identity proof.
    const value=integer(element.value),aria=element.getAttribute('aria-valuenow');
    put(key,element,aria!==null&&integer(aria)!==value?null:value,'number-input');
   }else put(key,element,integer(element.getAttribute('aria-valuenow')),'aria-value');
  }
  const labels:{element:Element;key:Kind}[]=[];
  for(const element of inside){work();if(['INPUT','BUTTON','SELECT','TEXTAREA'].includes(element.tagName)||element.getAttribute('role')==='button')continue;const key=kind(s.rendered(element));if(key)labels.push({element,key});}
  // Ignore repeated wrappers around the same rendered label, not distinct rows.
  const leafLabels=labels.filter(row=>!labels.some(other=>{work();return other!==row&&other.key===row.key&&under(other.element,row.element);}));
  for(const {element:label,key} of leafLabels){
   work();let row=parent(label);
   for(let depth=0;row&&depth<6&&under(row,within);depth++,row=parent(row)){
    if(['BODY','HTML'].includes(row.tagName))break;
    if(new Set(leafLabels.filter(other=>under(other.element,row!)).map(other=>other.key)).size!==1)break;
    const descendants=inside.filter(e=>under(e,row!));
    if(descendants.some(e=>{work();return found.get(key)?.has(e);}))break;
    const buttons=descendants.filter(button);
    const direction=(e:Element,up:boolean)=>{const text=s.label(e)??'';return (up?/^(?:\+|Increase(?:\s+(?:Rooms?|Adults?|Children|Child|Kids?))?|Add(?:\s+(?:Rooms?|Adults?|Children|Child|Kids?))?)$/i:/^(?:[-−]|Decrease(?:\s+(?:Rooms?|Adults?|Children|Child|Kids?))?|Remove(?:\s+(?:Rooms?|Adults?|Children|Child|Kids?))?)$/i).test(text)&&(!/rooms?|adults?|children|child|kids?/i.test(text)||kind(text.replace(/^(?:Increase|Decrease|Add|Remove)\s+/i,''))===key);};
    const plus=buttons.filter(e=>direction(e,true)),minus=buttons.filter(e=>direction(e,false));
    if(plus.length!==1||minus.length!==1)continue;
    const digits=descendants.filter(e=>{work();return ['SPAN','DIV','P','OUTPUT'].includes(e.tagName)&&!buttons.some(button=>under(e,button))&&!descendants.some(child=>{work();return child!==e&&under(child,e);})&&integer(s.rendered(e))!==null;});
    const grouped=digits.filter(number=>{
     const group=parent(number);if(!group||!under(group,row!)||!under(plus[0]!,group)||!under(minus[0]!,group))return false;
     const text=s.rendered(group,160);return text!==null&&!/age|years?|under|over|minimum|maximum|total|guests?/i.test(text);
    });
    if(grouped.length===1)put(key,grouped[0]!,integer(s.rendered(grouped[0]!)),'visible-counter');
    else if(grouped.length>1)for(const number of grouped)put(key,number,integer(s.rendered(number)),'visible-counter');
    break;
   }
  }
  // Publish the three values and rows atomically: checkpoints must not split them.
  guard();out.rows=[];let ambiguous=false,missing=false;
  for(const key of ['rooms','adults','children'] as const){const entries=[...(found.get(key)?.values()??[])];
   if(conflicting.has(key)||entries.length>1){out[key]=null;ambiguous=true;out.rows.push({label:names[key],value:null,source:'ambiguous'});}
   else if(entries.length===1){out[key]=entries[0]!.value;missing ||= out[key]===null;out.rows.push({label:names[key],...entries[0]!});}
   else {out[key]=null;missing=true;out.rows.push({label:names[key],value:null,source:'missing'});}
  }
  // Adults Per Room proves the requested total only with an actual single-room counter.
  if(ambiguous)out.reason='counters-ambiguous';else if(missing)out.reason='counters-missing';else if(out.rooms!==1||out.adults!==adults||out.children!==0)out.reason='mismatch';else {out.outcome='verified';out.reason=null;}
 }
 try{
  if(typeof href!=='string'||href.length>4096||!Number.isInteger(adults)||adults<1||adults>4||!Number.isSafeInteger(deadline)||deadline>Date.now()+12000)stop('context');
  guard();observer=new MutationObserver(()=>{if(observer){dirty=true;waiter?.();}});observer.observe(initialDocument,observation);
  let s=scan(),matches=controls(s);if(matches.length!==1)return unverified(matches.length?'control-ambiguous':'control-missing');
  const control=matches[0]!,initialControls=new Set(matches);
  let refs=controlledRefs(control),prior=new Set(contexts(s,refs)),nested:Element|null=null,proof:Editor|null=null,inspected:Element|null=null;
  s=scan();matches=controls(s);if(matches.length!==1||matches[0]!==control)return unverified('control-ambiguous');
  if(!click(control,()=>{out.opened=true;}))return unverified('control-missing');
  while(true){
   s=scan();matches=controls(s);documentBound(control);if(inspected)documentBound(inspected);
   if(inspected&&!inspected.isConnected)return unverified('context-ambiguous');
   if(inspected&&!s.context(inspected))stop('context');
   if(!control.isConnected)return unverified('control-ambiguous');
   if(!s.context(control))stop('context');
   if(nested){
    documentBound(nested);if(proof)documentBound(proof.scope);
    if(!nested.isConnected||!proof||!proof.scope.isConnected)return unverified('control-ambiguous');
    if(!s.context(nested)||!s.context(proof.scope))stop('context');
    for(const anchor of [proof.destination,proof.checkin,proof.checkout,proof.update]){
     documentBound(anchor);if(!anchor.isConnected||!under(anchor,proof.scope))return unverified('context-ambiguous');
     if(!s.context(anchor))stop('context');
    }
    if(!under(nested,proof.scope)||matches.some(e=>e!==control&&e!==nested))return unverified('control-ambiguous');
   }else{
    const extra=matches.filter(e=>e!==control);
    if(extra.length>1)return unverified('control-ambiguous');
    if(extra.length===1){
     const candidate=extra[0]!;if(initialControls.has(candidate))return unverified('control-ambiguous');
     const found=editor(s,candidate);
     if(found==='ambiguous')return unverified('context-ambiguous');
     if(!found){out.reason='context-missing';await pause();continue;}
     const nextRefs=controlledRefs(candidate),beforeSecond=new Set(contexts(s,nextRefs));
     // Reacquire proof immediately before the sole second click; never replay a selector.
     s=scan();matches=controls(s);
     if(!control.isConnected||!candidate.isConnected||matches.filter(e=>e!==control).length!==1||!matches.includes(candidate))return unverified('control-ambiguous');
     if(!s.context(control)||!s.context(candidate)||!s.context(found.scope))stop('context');
     if(!sameEditor(found,editor(s,candidate)))return unverified('context-ambiguous');
     if(!click(candidate,()=>{}))return unverified('control-missing');
     nested=candidate;proof=found;refs=nextRefs;prior=beforeSecond;continue;
    }
   }
   const fresh=newlyVisible(s,refs,prior);if(fresh.length>1)return unverified('context-ambiguous');
   if(fresh.length===1){if(inspected&&fresh[0]!==inspected)return unverified('context-ambiguous');inspected=fresh[0]!;counters(s,inspected);guard();if(out.reason!=='counters-missing')return out;}
   else out.reason='context-missing';await pause();
  }
 }catch(error){
  if(error!=='deadline'){out.rooms=null;out.adults=null;out.children=null;out.rows=[];}
  if(error==='deadline'){out.outcome='timeout';out.reason='deadline';}
  else if(['access-denied','challenge','rate-limited'].includes(String(error))){out.outcome=error as 'access-denied'|'challenge'|'rate-limited';out.reason='refusal';}
  else {out.outcome='site-changed';out.reason=error==='document'?'document':'context';}
  return out;
 }finally{stopObserving();if(timer!==undefined){clearTimeout(timer);timer=undefined;}waiter=null;}
}
