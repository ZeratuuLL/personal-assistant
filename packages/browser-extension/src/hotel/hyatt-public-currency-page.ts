import type {HyattCurrencyOperation} from './hyatt-public-price-protocol.js';
// Serialized alone in ISOLATED; only normal public Currency control clicks.
export async function hyattPublicCurrencyPage(href:string,deadline:number):Promise<HyattCurrencyOperation> {
 const out:HyattCurrencyOperation={outcome:'unverified',reason:'context',displayed:null,options:[],preferenceMayPersist:false,opened:false,selected:false};
 const initialDocument=document;
 const privateText=/[\p{Cc}<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|worldofhyatt|confirmation|reservation|payment|receipt|checkout|recent|history|saved/iu;
 const safe=(value:unknown,max=160):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!privateText.test(value);
 const normalize=(value:string)=>value.normalize('NFKC').replace(/\s+/g,' ').trim();
 const excluded=new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','SELECT','TEXTAREA']);
 const parent=(element:Element):Element|null=>element.assignedSlot??element.parentElement??(element.parentNode instanceof ShadowRoot?element.parentNode.host:null);
 const under=(child:Element,ancestor:Element)=>{let node:Element|null=child;for(let steps=0;node&&steps<64;steps++,node=parent(node))if(node===ancestor)return true;return false;};
 const stop=(reason:'document'|'deadline'|'context'|'access-denied'|'challenge'|'rate-limited'):never=>{throw reason;};
 const sameQuery=()=>{try{const before=new URL(href),after=new URL(location.href);return after.origin===before.origin&&after.pathname===before.pathname&&!after.username&&!after.password&&[...after.searchParams].length<=256&&['checkinDate','checkoutDate','rooms','adults'].every(key=>before.searchParams.getAll(key).length===1&&after.searchParams.getAll(key).length===1&&after.searchParams.get(key)===before.searchParams.get(key));}catch{return false;}};
 const guard=()=>{if(document!==initialDocument||location.origin!=='https://www.hyatt.com'||location.href!==href&&(!out.selected||!sameQuery()))stop('document');if(Date.now()>=deadline-500)stop('deadline');};
 const pause=async()=>{guard();if(Date.now()+100>=deadline-500)stop('deadline');await new Promise<void>(resolve=>setTimeout(resolve,100));guard();};
 const click=(element:Element,record:()=>void)=>{guard();if(!(element instanceof HTMLElement)||element.hasAttribute('disabled')||element.getAttribute('aria-disabled')==='true')stop('context');record();HTMLElement.prototype.click.call(element);};
 function scan(){
  guard();const elements:Element[]=[],pending:{node:Node;depth:number}[]=[{node:document.documentElement,depth:0}],seen=new Set<Node>();let steps=0;
  while(pending.length){const {node,depth}=pending.pop()!;if(!node||++steps>24000||seen.has(node))stop('context');if(steps%256===0)guard();seen.add(node);
   if(node.nodeType===1){const element=node as Element;elements.push(element);if(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','TEXTAREA'].includes(element.tagName))continue;if(element.shadowRoot){if(depth>=32||element.shadowRoot.host!==element)stop('context');pending.push({node:element.shadowRoot,depth:depth+1});}}
   let child=node.lastChild;while(child){if(pending.length>24000)stop('context');pending.push({node:child,depth});child=child.previousSibling;}
  }
  const authForms=new Set<Element>();
  for(const element of elements){if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(element.tagName))continue;const type=element.getAttribute('type')??'',auto=element.getAttribute('autocomplete')??'';
   if(['password','email'].includes(type.toLowerCase())||auto.length>256||auto.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token))){const form=(element as HTMLInputElement).form;if(form)authForms.add(form);const tree=element.getRootNode();if(tree instanceof ShadowRoot)authForms.add(tree.host);}
  }
  const visibility=new Map<Element,boolean>(),contexts=new Map<Element,boolean>();
  const context=(element:Element):boolean=>{
   if(contexts.has(element))return contexts.get(element)!;
   let current:Element|null=element,steps=0,ok=true;
   while(current){if(++steps>64)stop('context');const classes=current.getAttribute('class')??'';
    if(classes.length>2048||/(?:^|[\s_-])(?:account|profile|auth|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes)||current.tagName.includes('-')&&privateText.test(current.tagName)||authForms.has(current)||['NAV','FOOTER'].includes(current.tagName)){ok=false;break;}
    const formId=current.getAttribute('form');if(formId&&[...authForms].some(form=>form.id===formId)){ok=false;break;}
    for(const key of ['id','name','role','data-testid','aria-label','autocomplete',...(current.tagName==='FORM'?['action']:[])]){const value=current.getAttribute(key);if(value&&(value.length>512||privateText.test(value))){ok=false;break;}}
    if(!ok)break;current=parent(current);
   }contexts.set(element,ok);return ok;
  };
  const visible=(element:Element):boolean=>{
   if(visibility.has(element))return visibility.get(element)!;let current:Element|null=element,steps=0,ok=element.getClientRects().length>0;
   while(ok&&current){if(++steps>64)stop('context');const style=getComputedStyle(current);if(current.hasAttribute('hidden')||current.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')ok=false;current=parent(current);}visibility.set(element,ok);return ok;
  };
  const rendered=(element:Element,max=160,selectedOption=false):string|null=>{
   if(!context(element)||!selectedOption&&!visible(element))return null;
   const pending:Node[]=[element],seen=new Set<Node>();let raw='',steps=0;
   while(pending.length){const node=pending.pop()!;if(++steps>256||seen.has(node))return null;seen.add(node);
    if(node.nodeType===1){const child=node as Element;if(excluded.has(child.tagName)||!context(child)||!selectedOption&&!visible(child))continue;if(child.shadowRoot){if(child.shadowRoot.host!==child)return null;pending.push(child.shadowRoot);}}
    if(node.nodeType===3){raw+=(node.nodeValue??'')+' ';if(raw.length>2048)return null;}
    let child=node.lastChild;while(child){if(pending.length>256)return null;pending.push(child);child=child.previousSibling;}
   }const text=normalize(raw);return safe(text,max)?text:null;
  };
  const label=(element:Element,max=160):string|null=>{if(!visible(element)||!context(element))return null;for(const key of ['aria-label','title']){const value=element.getAttribute(key);if(value?.trim())return safe(value,max)?normalize(value):null;}return rendered(element,max);};
  const publicElements=elements.filter(element=>visible(element)&&context(element));
  for(const element of publicElements){if(!/^H[1-6]$/.test(element.tagName)&&element.getAttribute('role')!=='alert')continue;const text=label(element,240)??'';if(/^(?:access denied|request blocked|forbidden)/i.test(text))stop('access-denied');if(/^(?:verify you are human|security check|checking your browser)/i.test(text))stop('challenge');if(/^(?:too many requests|rate limit)/i.test(text))stop('rate-limited');}
  guard();return {elements:publicElements,visible,context,rendered,label};
 }

 const usd=['USD','US Dollar','US Dollars','U.S. Dollar','U.S. Dollars','United States Dollar'];
 const controls=(s:ReturnType<typeof scan>)=>s.elements.filter(e=>(e.getAttribute('role')==='combobox'||e.tagName==='SELECT')&&s.label(e)==='Currency');
 // An overlay may hide the original opener; it may not substitute another one.
 const openerFailure=(s:ReturnType<typeof scan>,control:Element):HyattCurrencyOperation['reason']=>{
  if(!control.isConnected)return 'control-missing';
  if(control.ownerDocument!==initialDocument||!s.context(control))return 'context';
  const matches=controls(s);if(matches.length>1)return 'control-ambiguous';
  if(matches.length===1&&matches[0]!==control||s.visible(control)&&matches[0]!==control)return 'context';
  return null;
 };
 const displayed=(s:ReturnType<typeof scan>,control:Element)=>{
  if(control instanceof HTMLSelectElement){const selected=[...control.selectedOptions];return selected.length===1?s.rendered(selected[0]!,160,true):null;}
  return s.rendered(control,160)?.replace(/^Currency\s*/,'').trim()||null;
 };
 const lists=(s:ReturnType<typeof scan>)=>{const result=s.elements.filter(e=>['listbox','menu'].includes(e.getAttribute('role')??''));if(result.length>64)stop('context');return result;};
 const choiceRows=(s:ReturnType<typeof scan>,list:Element)=>{
  const options=s.elements.filter(e=>under(e,list)&&['option','menuitem','menuitemradio'].includes(e.getAttribute('role')??''));if(options.length>128)stop('context');
  return options.map(element=>({element,text:s.label(element)})).filter((row):row is {element:Element;text:string}=>row.text!==null);
 };
 const optionEvidence=(rows:{text:string}[])=>{const likely=(text:string)=>/\b(?:USD|US Dollars?|U\.S\. Dollars?|United States Dollar)\b/i.test(text);return [...rows.filter(row=>likely(row.text)),...rows.filter(row=>!likely(row.text))].slice(0,16).map(row=>row.text);};
 const failed=(reason:HyattCurrencyOperation['reason'])=>{out.reason=reason;return out;};
 try{
  if(typeof href!=='string'||href.length>4096||!Number.isSafeInteger(deadline)||deadline>Date.now()+4000)stop('context');
  let s=scan(),matches=controls(s);
  if(matches.length!==1)return failed(matches.length?'control-ambiguous':'control-missing');
  const control=matches[0]!;out.displayed=displayed(s,control);
  if(out.displayed&&usd.includes(out.displayed)){out.outcome='already-usd';out.reason=null;return out;}
  if(control instanceof HTMLSelectElement)return failed('context');
  const prior=new Set(lists(s));
  // Fresh proof immediately before the click; no asynchronous gap or selector replay.
  s=scan();matches=controls(s);if(matches.length!==1||matches[0]!==control)return failed(matches.length>1?'control-ambiguous':'context');
  guard();click(control,()=>{out.opened=true;});
  let list:Element|undefined;
  while(!list){s=scan();const opener=openerFailure(s,control);if(opener)return failed(opener);
   const fresh=lists(s).filter(element=>!prior.has(element));if(fresh.length>1)return failed('list-ambiguous');if(fresh.length===1){list=fresh[0];break;}
   out.reason='list-missing';await pause();
  }
  let rows=choiceRows(s,list!);
  while(!rows.length){out.reason='usd-missing';await pause();s=scan();const opener=openerFailure(s,control);if(opener)return failed(opener);const current=lists(s).filter(element=>!prior.has(element));if(current.length!==1||current[0]!==list)return failed(current.length>1?'list-ambiguous':'context');rows=choiceRows(s,list!);}
  let choices=rows.filter(row=>usd.includes(row.text));out.options=optionEvidence(rows);
  if(choices.length!==1)return failed(choices.length?'usd-ambiguous':'usd-missing');
  s=scan();const opener=openerFailure(s,control);if(opener)return failed(opener);const fresh=lists(s).filter(element=>!prior.has(element));
  if(fresh.length!==1||fresh[0]!==list)return failed(fresh.length>1?'list-ambiguous':fresh.length===0?'list-missing':'context');
  rows=choiceRows(s,list!);choices=rows.filter(row=>usd.includes(row.text));out.options=optionEvidence(rows);
  if(choices.length!==1)return failed(choices.length?'usd-ambiguous':'usd-missing');
  guard();click(choices[0]!.element,()=>{out.selected=true;out.preferenceMayPersist=true;});
  while(true){s=scan();const opener=openerFailure(s,control);if(opener)return failed(opener);out.displayed=s.visible(control)?displayed(s,control):null;
   if(out.displayed&&usd.includes(out.displayed)){out.outcome='selected';out.reason=null;return out;}
   out.reason='selection-unconfirmed';await pause();
  }
 }catch(error){
  if(error==='deadline'){out.outcome='timeout';out.reason='deadline';}
  else if(['access-denied','challenge','rate-limited'].includes(String(error))){out.outcome=error as 'access-denied'|'challenge'|'rate-limited';out.reason='refusal';out.displayed=null;out.options=[];}
  else {out.outcome='site-changed';out.reason=error==='document'?'document':'context';out.displayed=null;out.options=[];}
  return out;
 }
}
