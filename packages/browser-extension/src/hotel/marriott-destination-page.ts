import type {MarriottDestinationEvidence,MarriottDestinationPageResult,MarriottDestinationDiagnostic,MarriottDestinationDiagnosticStage,MarriottDestinationDiagnosticReason} from './marriott-destination-protocol.js';

// Serialized alone into the isolated world. Only ordinary DOM APIs are used;
// these local guards intentionally do not depend on module scope.
export async function marriottDestinationPage(destination:string,pinnedHref:string,operationDeadline:number):Promise<MarriottDestinationPageResult> {
 let stage:MarriottDestinationDiagnosticStage='pre-fill-pin';
 const result=(outcome:MarriottDestinationPageResult['outcome'],evidence:MarriottDestinationEvidence|null=null,diagnostic:MarriottDestinationDiagnostic|null=null):MarriottDestinationPageResult=>({outcome,evidence,diagnostic});
 const changed=(reason:MarriottDestinationDiagnosticReason)=>result('site-changed',null,{stage,reason});
 class InspectionFailure extends Error {constructor(readonly reason:MarriottDestinationDiagnosticReason){super('inspection-failed');}}
 // Export redaction intentionally remains stricter than internal context tests.
 // A public component identifier or provider brand alone is not account context.
 const privateText=/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?in|log[\s_-]?in|member|loyalty|bonvoy|worldofhyatt|confirmation|payment|receipt|recent|history|saved/i;
 const accountContext=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
 const historyContext=/recent|history|saved/i;
 const safe=(value:unknown,max:number):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!privateText.test(value)&&!/[<>]|https?:\/\//i.test(value);
 const safeId=(value:unknown):value is string=>safe(value,128)&&/^[A-Za-z0-9_:.-]+$/.test(value);
 const attr=(element:Element,name:string)=>element.getAttribute(name);
 const root=document.documentElement;
 const pinReason=():MarriottDestinationDiagnosticReason|null=>location.origin!=='https://www.marriott.com'?'origin-mismatch':location.href!==pinnedHref?'url-changed':document.documentElement!==root?'document-changed':null;
 const skipped=new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','TEXTAREA']);
 type ContextReason='context-account'|'context-history'|'context-footer'|'context-auth-form'|'context-sensitive-control'|'context-oversized'|'ancestor-limit';
 let visibility=new Map<Element,boolean>(),metadataPrivacy=new Map<Element,ContextReason|null>();
 function walk(start:Node,limit:number,visit:(node:Node)=>boolean):boolean {
  const pending:{node:Node;siblings:boolean}[]=[{node:start,siblings:false}];let count=0;
  while(pending.length){
   const {node,siblings}=pending.pop()!;if(++count>limit)return false;
   if(siblings&&node.nextSibling)pending.push({node:node.nextSibling,siblings:true});
   if(visit(node)&&node.firstChild)pending.push({node:node.firstChild,siblings:true});
  }
  return true;
 }
 function visible(element:Element):boolean {
  const cached=visibility.get(element);if(cached!==undefined)return cached;
  const finish=(value:boolean)=>{visibility.set(element,value);return value;};
  if(element.getClientRects().length===0)return finish(false);
  let current:Element|null=element,depth=0;
  while(current){
   if(++depth>64)throw new InspectionFailure('ancestor-limit');
   if(current.hasAttribute('hidden')||attr(current,'aria-hidden')==='true')return finish(false);
   const style=getComputedStyle(current);
   if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return finish(false);
   current=current.parentElement;
  }
  return finish(true);
 }
 function privateMetadata(element:Element):ContextReason|null {
  const cached=metadataPrivacy.get(element);if(cached!==undefined)return cached;
  const finish=(value:ContextReason|null)=>{metadataPrivacy.set(element,value);return value;};
  if(element.tagName==='FOOTER')return finish('context-footer');
  for(const name of ['id','name','role','data-testid','aria-label','autocomplete',...(element.tagName==='FORM'?['action']:[])]){
   const raw=attr(element,name);if(!raw)continue;
   if(raw.length>512)return finish('context-oversized');
   if(accountContext.test(raw))return finish('context-account');
   if(historyContext.test(raw))return finish('context-history');
  }
  // Classes are optional context hints. Ignore oversized lists; required native
  // form/control checks and explicit metadata still apply independently.
  const classes=attr(element,'class')??'';
  if(classes.length<=2048){
   if(/(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment)(?:$|[\s_-])/i.test(classes))return finish('context-account');
   if(/(?:^|[\s_-])(?:recent|history|saved)(?:$|[\s_-])/i.test(classes))return finish('context-history');
  }
  if(element.tagName.includes('-')){
   if(accountContext.test(element.tagName))return finish('context-account');
   if(historyContext.test(element.tagName))return finish('context-history');
  }
  return finish(null);
 }
 function sensitive(element:Element):boolean {
  if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(element.tagName))return false;
  const type=(attr(element,'type')??'').toLowerCase(),autocomplete=attr(element,'autocomplete')??'';
  return ['password','email'].includes(type)||autocomplete.length>256||autocomplete.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
 }
 function scan(){
  // Each poll receives fresh caches so hydration and visibility changes count.
  visibility=new Map();metadataPrivacy=new Map();
  const elements:Element[]=[],ids=new Map<string,Element[]>(),authForms=new Set<Element>(),sensitiveControls:Element[]=[];
  if(!root||!walk(root,24000,node=>{
   if(node.nodeType!==1)return true;const element=node as Element;elements.push(element);
   const id=attr(element,'id');if(id&&id.length<=128){const matches=ids.get(id)??[];matches.push(element);ids.set(id,matches);}
   if(sensitive(element)){
    sensitiveControls.push(element);
    const form=(element as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|HTMLButtonElement).form;if(form)authForms.add(form);
   }
   return !skipped.has(element.tagName);
  }))throw new InspectionFailure('dom-limit');
  const contexts=new Map<Element,ContextReason|null>();
  const contextReason=(element:Element):ContextReason|null=>{
   const cached=contexts.get(element);if(cached!==undefined)return cached;
   const finish=(value:ContextReason|null)=>{contexts.set(element,value);return value;};
   if(['INPUT','SELECT','TEXTAREA','BUTTON'].includes(element.tagName)){
    const form=(element as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|HTMLButtonElement).form;
    if(form){if(authForms.has(form))return finish('context-auth-form');const reason=privateMetadata(form);if(reason)return finish(reason);}
   }
   let current:Element|null=element,depth=0;
   while(current){
    if(++depth>64)return finish('ancestor-limit');
    if(authForms.has(current))return finish('context-auth-form');
    const reason=privateMetadata(current);if(reason)return finish(reason);
    if(sensitive(current))return finish('context-sensitive-control');current=current.parentElement;
   }
   return finish(null);
  };
  const publicContext=(element:Element)=>contextReason(element)===null;
  const publicContainer=(element:Element)=>publicContext(element)&&!sensitiveControls.some(control=>element.contains(control));
  const label=(element:Element,max:number,checkContext=true):string|null=>{
   let raw='',overflow=false;
   const complete=walk(element,96,node=>{
    if(node.nodeType===1){const child=node as Element;return !skipped.has(child.tagName)&&!['INPUT','SELECT'].includes(child.tagName)&&visible(child)&&(!checkContext||publicContext(child));}
    if(node.nodeType===3){const text=node.nodeValue??'';if(text.length>512-raw.length)overflow=true;else if(!overflow)raw+=text;}
    return !overflow;
   });
   const text=raw.replace(/\s+/g,' ').trim();return complete&&!overflow&&safe(text,max)?text:null;
  };
  let refusal:MarriottDestinationPageResult['outcome']|null=null,markers=0;
  for(const element of elements){
   if(!['H1','H2','H3'].includes(element.tagName)&&attr(element,'role')!=='alert')continue;
   if(++markers>80)throw new InspectionFailure('refusal-marker-limit');if(!visible(element))continue;
   const text=label(element,240,false);if(!text)continue;
   if(/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected)|you (?:do not|don't) have permission to access(?: this (?:page|site|server))?)[.!]?$/i.test(text))refusal='access-denied';
   else if(/^(?:verify (?:that )?you are (?:a )?human|please verify (?:that )?you are (?:a )?human|verify your identity|security (?:check|verification)|are you a robot\?|checking your browser(?: before accessing)?|complete the (?:captcha|security check))[.!]?$/i.test(text)&&refusal!=='access-denied')refusal='challenge';
   else if(/^(?:(?:429\s*[-:]?\s*)?too many requests|rate limit(?:ed| exceeded)?|you (?:have |are )?(?:sent|sending|making) too many requests)[.!]?$/i.test(text)&&!refusal)refusal='rate-limited';
  }
  return {elements,ids,publicContext,contextReason,publicContainer,label,refusal};
 }
 // Selection reads only the observed public control contract. Reacquisition
 // never enters the one-time focus/setter/event sequence below.
 function selectInput(current:ReturnType<typeof scan>){
  const inputs:HTMLInputElement[]=[];
  let unavailable:MarriottDestinationDiagnosticReason='input-missing',invalid:MarriottDestinationDiagnosticReason|null=null;
  for(const element of current.elements){
   if(!(element instanceof HTMLInputElement)||attr(element,'name')!=='input-text-Destination')continue;
   if((attr(element,'type')??'text').toLowerCase()!=='text'){invalid='input-changed';continue;}
   if(element.matches(':disabled')||element.hasAttribute('readonly')||attr(element,'aria-disabled')==='true'){unavailable='input-disabled';continue;}
   if(!visible(element)){unavailable='input-hidden';continue;}
   const exclusion=current.contextReason(element);if(exclusion){invalid=exclusion;continue;}
   inputs.push(element);
  }
  if(inputs.length>1)return {input:undefined,reason:'input-ambiguous' as const,terminal:true};
  if(inputs.length===1)return {input:inputs[0],reason:null,terminal:false};
  return {input:undefined,reason:invalid??unavailable,terminal:invalid!==null};
 }
 try{
  let guard=pinReason();if(guard)return changed(guard);
  if(!safe(destination,120)||!Number.isSafeInteger(operationDeadline)||Date.now()>=operationDeadline)return changed('invalid-input');
  stage='input-readiness';
  let input:HTMLInputElement|undefined;
  const inputDeadline=Math.min(operationDeadline,Date.now()+8000);
  while(!input){
   guard=pinReason();if(guard)return changed(guard);
   const first=scan();if(first.refusal)return result(first.refusal);
   const selected=selectInput(first);if(selected.reason==='input-ambiguous')return changed(selected.reason);
   input=selected.input;
   if(!input){if(Date.now()>=inputDeadline)return changed(selected.reason!);await new Promise<void>(resolve=>setTimeout(resolve,Math.min(250,inputDeadline-Date.now())));}
  }
  stage='fill';const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(!setter)return changed('setter-unavailable');
  stage='focus';HTMLElement.prototype.focus.call(input,{preventScroll:true});guard=pinReason();if(guard)return changed(guard);
  // Focus can synchronously remount the control. Rescan with fresh caches before
  // the first setter; never focus a replacement or restart readiness timing.
  if(!input.isConnected)stage='pre-fill-reacquisition';
  while(true){
   guard=pinReason();if(guard)return changed(guard);
   const current=scan();if(current.refusal)return result(current.refusal);
   const selected=selectInput(current);
   if(input.isConnected){if(selected.input!==input)return changed(selected.reason??'input-changed');break;}
   if(selected.input){input=selected.input;break;}
   if(selected.terminal||Date.now()>=inputDeadline)return changed(selected.reason!);
   await new Promise<void>(resolve=>setTimeout(resolve,Math.min(250,inputDeadline-Date.now())));
  }
  stage='fill';setter.call(input,destination);
  stage='input-event';input.dispatchEvent(new Event('input',{bubbles:true}));guard=pinReason();if(guard)return changed(guard);
  stage='change-event';input.dispatchEvent(new Event('change',{bubbles:true}));
  const deadline=Math.min(operationDeadline,Date.now()+10000);
  stage='catalog-read';
  while(true){
   stage=input.isConnected?'catalog-read':'input-reacquisition';
   guard=pinReason();if(guard)return changed(guard);
   const current=scan();if(current.refusal)return result(current.refusal);
   if(!input.isConnected){
    const selected=selectInput(current);
    if(selected.input)input=selected.input;
    else{
     if(selected.terminal||Date.now()>=deadline)return changed(selected.reason!);
     await new Promise<void>(resolve=>setTimeout(resolve,Math.min(250,deadline-Date.now())));continue;
    }
   }
   stage='catalog-read';
   const exclusion=current.contextReason(input);if(exclusion)return changed(exclusion);
   if(!visible(input))return changed('input-hidden');
   if((attr(input,'type')??'text').toLowerCase()!=='text'||attr(input,'name')!=='input-text-Destination')return changed('input-changed');
   if(input.matches(':disabled')||input.hasAttribute('readonly')||attr(input,'aria-disabled')==='true')return changed('input-disabled');
   const owners:{element:Element;owner:'input'|'combobox'}[]=[{element:input,owner:'input'}];
   let ancestor=input.parentElement,depth=0;
   while(ancestor&&++depth<=8){
    if(attr(ancestor,'role')==='combobox'){
     // Custom widgets' properties and shadow internals are never inspected.
     if(!ancestor.tagName.includes('-')&&current.publicContainer(ancestor)&&visible(ancestor))owners.push({element:ancestor,owner:'combobox'});
     break;
    }
    ancestor=ancestor.parentElement;
   }
   const relationships:MarriottDestinationEvidence['relationships']=[],catalogs=new Set<Element>();let unsupported=false;
   for(const {element,owner} of owners)for(const attribute of ['aria-controls','aria-owns','aria-activedescendant','list'] as const){
    if(owner==='combobox'&&attribute==='list')continue;
    const raw=attr(element,attribute);if(raw===null)continue;
    if(raw.length>1031){unsupported=true;continue;}
    const refs=raw.trim().split(/\s+/);
    if(refs.length>8||!refs.every(safeId)||new Set(refs).size!==refs.length||['list','aria-activedescendant'].includes(attribute)&&refs.length!==1){unsupported=true;continue;}
    const resolved:Element[]=[];let valid=true;
    for(const ref of refs){
     const matches=current.ids.get(ref);if(matches?.length!==1){valid=false;break;}
     let target=matches[0]!;
     if(!current.publicContainer(target)){valid=false;break;}
     if(attribute==='aria-activedescendant'){
      if(attr(target,'role')!=='option'){valid=false;break;}
      let parent=target.parentElement,n=0;
      while(parent&&++n<=8&&attr(parent,'role')!=='listbox')parent=parent.parentElement;
      if(!parent||n>8||!current.publicContainer(parent)){valid=false;break;}target=parent;
     }else if(attribute==='list'?target.tagName!=='DATALIST':attr(target,'role')!=='listbox'){valid=false;break;}
     resolved.push(target);
    }
    if(!valid){unsupported=true;continue;}
    for(const catalog of resolved)catalogs.add(catalog);
    relationships.push({owner,attribute,ids:refs});
   }
   if(catalogs.size>1)unsupported=true;
   const evidence:MarriottDestinationEvidence={relationships:unsupported?[]:relationships,options:[]};
   if(!unsupported&&catalogs.size===1){
    const catalog=[...catalogs][0]!;
    // Datalist option values are never read; only visibly rendered labels count.
    const complete=walk(catalog,2048,node=>{
     if(node.nodeType!==1)return true;const element=node as Element;
     if(skipped.has(element.tagName)||!current.publicContext(element)||!visible(element))return false;
     if(element!==catalog&&(attr(element,'role')==='listbox'||element.tagName==='DATALIST'))return false;
     if((catalog.tagName==='DATALIST'?element.tagName==='OPTION':attr(element,'role')==='option')){
      const id=attr(element,'id');
      if(evidence.options.length<12&&safeId(id)&&current.ids.get(id)?.length===1){const text=current.label(element,160);if(text)evidence.options.push({id,label:text});}
      return false;
     }
     return true;
    });
    if(!complete)return changed('catalog-limit');
   }
   if(new TextEncoder().encode(JSON.stringify(evidence)).byteLength>23*1024)return changed('evidence-limit');
   guard=pinReason();if(guard)return changed(guard);
   if(evidence.options.length)return result('catalog',evidence);
   if(Date.now()>=deadline)return result(unsupported||catalogs.size===0?'unsupported-relationship':'no-catalog',evidence);
   await new Promise<void>(resolve=>setTimeout(resolve,Math.min(250,deadline-Date.now())));
  }
 }catch(error){return changed(error instanceof InspectionFailure?error.reason:'unexpected-exception');}
}
