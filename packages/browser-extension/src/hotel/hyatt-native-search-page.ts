import type {HyattNativePageResult,HyattNativeReason,HyattNativeSelection} from './hyatt-native-search-protocol.js';
// Serialized alone in the isolated world; all guards are local and use public DOM.
export async function hyattNativeSearchPage(destination:string,pinnedHref:string,operationDeadline:number,mode:'select'|'submit',accepted:HyattNativeSelection|null=null):Promise<HyattNativePageResult> {
 let stageReason:HyattNativeReason='input-unavailable';
 const root=document.documentElement;
 const privateText=/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|worldofhyatt|confirmation|reservation|payment|receipt|checkout|recent|history|saved/i;
 const safe=(value:unknown,max=160):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!privateText.test(value);
 const norm=(value:string)=>value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
 const result=(outcome:HyattNativePageResult['outcome'],reason:HyattNativeReason|null,selection:HyattNativeSelection|null=null,choices:string[]=[]):HyattNativePageResult=>({outcome,reason,selection,choices});
 class Guard extends Error {constructor(readonly reason:HyattNativeReason,readonly outcome:'access-denied'|'challenge'|'rate-limited'='access-denied'){super('public-page-guard');}}
 const parent=(element:Element):Element|null=>element.parentElement??((element.getRootNode() instanceof ShadowRoot)?(element.getRootNode() as ShadowRoot).host:null);
 const pin=()=>{if(location.origin!=='https://www.hyatt.com'||location.href!==pinnedHref||!root||root!==document.documentElement)throw new Guard('document-changed');if(Date.now()>=operationDeadline)throw new Guard('deadline');};
 const wait=async(end:number)=>{pin();await new Promise<void>(resolve=>setTimeout(resolve,Math.min(200,Math.max(1,end-Date.now()))));pin();};
 const excluded=new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','TEXTAREA']);
 function walk(start:Node,limit:number,visit:(node:Node)=>boolean):void {
  const pending:{node:Node;depth:number}[]=[{node:start,depth:0}],seen=new Set<Node>();let count=0;
  while(pending.length){const {node,depth}=pending.pop()!;if(++count>limit||seen.has(node))throw new Guard('dom-limit');seen.add(node);if(!visit(node))continue;
   if(node.nodeType===1){const element=node as Element;if(excluded.has(element.tagName))continue;if(element.shadowRoot){if(depth>=32||element.shadowRoot.host!==element)throw new Guard('dom-limit');pending.push({node:element.shadowRoot,depth:depth+1});}}
   // Sibling links keep the traversal bounded without copying huge child lists.
   let child=node.firstChild;while(child){if(pending.length>limit)throw new Guard('dom-limit');pending.push({node:child,depth});child=child.nextSibling;}
  }
 }
 function visible(element:Element):boolean {
  if(element.getClientRects().length===0)return false;let current:Element|null=element,steps=0;
  while(current){if(++steps>64)throw new Guard('dom-limit');if(current.hasAttribute('hidden')||current.getAttribute('aria-hidden')==='true')return false;
   const style=getComputedStyle(current);if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;current=parent(current);
  }return true;
 }
 const enabled=(element:Element)=>!element.matches(':disabled')&&element.getAttribute('aria-disabled')!=='true'&&!element.hasAttribute('disabled');
 function metadataPrivate(element:Element):boolean {
  for(const key of ['id','name','role','data-testid','aria-label','autocomplete']){const raw=element.getAttribute(key);if(raw&&(raw.length>512||privateText.test(raw)))return true;}
  return element.tagName.includes('-')&&privateText.test(element.tagName);
 }
 const sensitive=(element:Element)=>['INPUT','SELECT','TEXTAREA'].includes(element.tagName)&&(['password','email'].includes((element.getAttribute('type')??'').toLowerCase())||/cc-|current-password|new-password|one-time-code|username|email/i.test(element.getAttribute('autocomplete')??''));
 let sensitiveForms=new Set<HTMLFormElement>();
 function context(element:Element,elements:Element[]):boolean {
  let current:Element|null=element,steps=0;
  while(current){if(++steps>64)throw new Guard('dom-limit');if(metadataPrivate(current)||sensitive(current))return false;
   if(current.tagName==='FORM'&&sensitiveForms.has(current as HTMLFormElement))return false;
   current=parent(current);
  }return true;
 }
 function label(element:Element):string|null {
  for(const key of ['aria-label','title']){const raw=element.getAttribute(key);if(raw?.trim())return safe(raw)?raw.replace(/\s+/g,' ').trim():null;if(raw&&raw.length>160)return null;}
  let raw='';walk(element,96,node=>{if(node.nodeType===1){const e=node as Element;if(excluded.has(e.tagName)||['INPUT','SELECT'].includes(e.tagName)||!visible(e))return false;}
   if(node.nodeType===3){raw+=node.nodeValue??'';if(raw.length>512)throw new Guard('catalog-invalid');}return true;});
  raw=raw.replace(/\s+/g,' ').trim();return safe(raw)?raw:null;
 }
 const under=(child:Element,ancestor:Element)=>{let current:Element|null=child,steps=0;while(current){if(++steps>64)throw new Guard('dom-limit');if(current===ancestor)return true;current=parent(current);}return false;};
 function common(input:Element,button:Element,elements:Element[]):Element|null {
  let ancestor:Element|null=parent(input);for(let steps=0;ancestor&&steps<12;steps++,ancestor=parent(ancestor)){
   if(['HTML','BODY'].includes(ancestor.tagName))return null;
   if(under(button,ancestor))return context(ancestor,elements)?ancestor:null;
  }return null;
 }
 function scan():{elements:Element[];field:HTMLInputElement|null} {
  pin();const elements:Element[]=[];walk(root!,24000,node=>{if(node.nodeType===1)elements.push(node as Element);return true;});
  sensitiveForms=new Set(elements.filter(sensitive).map(e=>(e as HTMLInputElement).form).filter((form):form is HTMLFormElement=>form!==null));
  const headings=elements.filter(e=>/^H[1-6]$/.test(e.tagName)&&visible(e)&&context(e,elements));
  for(const heading of headings){const text=label(heading)??'';if(/access denied|request blocked/i.test(text))throw new Guard('refusal');if(/verify you are human|captcha|security check/i.test(text))throw new Guard('refusal','challenge');if(/too many requests|rate limit/i.test(text))throw new Guard('refusal','rate-limited');}
  const inputs=elements.filter(e=>e.tagName==='INPUT'&&e.getAttribute('id')==='search-term'&&e.getAttribute('name')==='search-term'&&visible(e));
  if(inputs.length>1)throw new Guard('input-ambiguous');const field=inputs[0] as HTMLInputElement|undefined;
  if(field&&(!['','text'].includes((field.getAttribute('type')??'').toLowerCase())||!context(field,elements)))throw new Guard('private-context');
  return {elements,field:field&&enabled(field)?field:null};
 }
 function catalog(field:HTMLInputElement,elements:Element[]):{state:'empty'|'pending'|'invalid'|'offered';options:{element:HTMLElement;label:string}[]} {
  const relations=[field.getAttribute('aria-controls'),field.getAttribute('aria-owns')].filter(v=>v!==null).join(' ').trim();
  if(relations.length>512)return {state:'invalid',options:[]};const refs=relations?relations.split(/\s+/):[];
  if(refs.some(ref=>!safe(ref,128)||!/^[A-Za-z0-9_:.-]+$/.test(ref))||new Set(refs).size!==refs.length)return {state:'invalid',options:[]};
  const active=field.getAttribute('aria-activedescendant');if(active){const matches=elements.filter(e=>e.getAttribute('id')===active&&e.getRootNode()===field.getRootNode());if(!safe(active,128)||!/^[A-Za-z0-9_:.-]+$/.test(active)||matches.length!==1||matches[0]!.getAttribute('role')!=='option')return {state:'invalid',options:[]};}
  const declared:Element[]=[];
  for(const ref of refs){const found=elements.filter(e=>e.getAttribute('id')===ref&&e.getRootNode()===field.getRootNode());if(found.length!==1||found[0]!.getAttribute('role')!=='listbox'||!context(found[0]!,elements))return {state:'invalid',options:[]};declared.push(found[0]!);}
  const visibleLists=elements.filter(e=>e.getAttribute('role')==='listbox'&&visible(e));
  if(visibleLists.some(e=>!context(e,elements))||declared.length>1||visibleLists.length>1)return {state:'invalid',options:[]};
  const selected=declared[0]??visibleLists[0];
  if(selected&&!declared.length&&!common(field,selected,elements))return {state:'invalid',options:[]};
  if(selected&&visibleLists.some(e=>e!==selected))return {state:'invalid',options:[]};
  const visibleOptions=elements.filter(e=>e.getAttribute('role')==='option'&&visible(e));
  if(visibleOptions.length>20||visibleOptions.some(e=>!selected||!under(e,selected)||!context(e,elements)))return {state:'invalid',options:[]};
  const options: {element:HTMLElement;label:string}[]=[];
  for(const option of visibleOptions){const text=label(option);if(!text||!(option instanceof HTMLElement))return {state:'invalid',options:[]};options.push({element:option,label:text});}
  if(field.getAttribute('aria-busy')==='true'||selected?.getAttribute('aria-busy')==='true')return {state:'pending',options:[]};
  if(options.length)return {state:'offered',options};
  return {state:field.getAttribute('aria-expanded')==='true'||!!selected&&visible(selected)?'pending':'empty',options:[]};
 }
 const ownValue=(field:HTMLInputElement)=>Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.get!.call(field) as string;
 function formAction(field:HTMLInputElement,button:HTMLElement):boolean {
  const forms=[field.form,(button as HTMLButtonElement).form].filter(Boolean) as HTMLFormElement[];
  if(field.form&&(button as HTMLButtonElement).form&&field.form!==(button as HTMLButtonElement).form)return false;
  const raw=[...forms.map(form=>form.getAttribute('action')),button.getAttribute('formaction')].filter(v=>v!==null) as string[];
  return raw.every(action=>{try{if(action.length>2048)return false;const url=new URL(action,location.href);return url.origin==='https://www.hyatt.com'&&!url.username&&!url.password&&/^\/(?!\/)[A-Za-z0-9/_.~-]*$/.test(url.pathname)&&!/^(?:\/res)(?:\/|$)/i.test(url.pathname)&&[...url.searchParams.keys()].every(name=>!/account|profile|password|credential|email|auth|token|secret|member|loyalty|reservation|payment|confirmation|checkout/i.test(name)||/^check[_.-]?out[_.-]?date$/i.test(name))&&(url.pathname==='/loyalty/en-US'||!/account|profile|auth|sign.?in|login|member|loyalty|worldofhyatt|reservation|confirmation|payment|receipt|checkout|password/i.test(url.pathname));}catch{return false;}});
 }
 try{
  if(!safe(destination)||!norm(destination))return result('site-changed','accepted-value');pin();
  if(mode==='select'){
   const inputEnd=Math.min(operationDeadline,Date.now()+2000);let initial=scan();
   while(!initial.field&&Date.now()<inputEnd){await wait(inputEnd);initial=scan();}
   if(!initial.field)return result('site-changed','input-unavailable');pin();
   const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;setter.call(initial.field,destination);
   initial.field.dispatchEvent(new Event('input',{bubbles:true,composed:true}));initial.field.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
   const end=Math.min(operationDeadline,Date.now()+10000);let last:ReturnType<typeof catalog>={state:'empty',options:[]};
   while(true){const state=scan();if(!state.field)return result('site-changed','input-unavailable');last=catalog(state.field,state.elements);
    if(last.state==='offered'){
     const matching=last.options.filter(option=>norm(option.label)===norm(destination));
     if(matching.length>1)return result('selection-unverified','choices-ambiguous',null,last.options.map(option=>option.label));
     if(matching.length===1){const match=matching[0]!;if(!enabled(match.element))return result('selection-unverified','option-unusable',null,last.options.map(option=>option.label));
      pin();if(Date.now()>=end)throw new Guard('deadline');match.element.click();
      const verifyEnd=Math.min(operationDeadline,Date.now()+2000);
      while(true){const verified=scan();if(verified.field){const after=catalog(verified.field,verified.elements);if(after.state==='invalid')return result('selection-unverified','catalog-invalid');
        if(after.state!=='pending'&&norm(ownValue(verified.field))===norm(match.label)&&after.state==='empty')return result('selection-ready',null,{provenance:'offered-option',selectedLabel:match.label});}
       if(Date.now()>=verifyEnd){const expired=verified.field?catalog(verified.field,verified.elements):null;return result('selection-unverified',expired?.state==='pending'?'catalog-pending':'accepted-value');}await wait(verifyEnd);
      }
     }
    }
    if(Date.now()>=end)break;await wait(end);
   }
   if(last.state==='offered')return result('selection-unverified','choices-unmatched',null,last.options.map(option=>option.label));
   if(last.state!=='empty')return result('selection-unverified',last.state==='invalid'?'catalog-invalid':'catalog-pending');
   const final=scan();if(!final.field||ownValue(final.field)!==destination)return result('site-changed','accepted-value');
   const rechecked=catalog(final.field,final.elements);if(rechecked.state!=='empty')return result('selection-unverified',rechecked.state==='invalid'?'catalog-invalid':'catalog-pending');pin();
   return result('selection-ready',null,{provenance:'typed-text',selectedLabel:null});
  }
  if(!accepted||!['typed-text','offered-option'].includes(accepted.provenance)||accepted.provenance==='offered-option'&&(!safe(accepted.selectedLabel)||norm(accepted.selectedLabel)!==norm(destination))||accepted.provenance==='typed-text'&&accepted.selectedLabel!==null)return result('site-changed','accepted-value');
  const end=Math.min(operationDeadline,Date.now()+2000);
  while(true){const state=scan();stageReason='input-unavailable';if(state.field){
    const expected=accepted.selectedLabel??destination,actual=ownValue(state.field);if(accepted.provenance==='typed-text'?actual!==destination:norm(actual)!==norm(expected))return result('site-changed','accepted-value');
    const offered=catalog(state.field,state.elements);if(accepted.provenance==='typed-text'&&offered.state!=='empty'||accepted.provenance==='offered-option'&&(offered.state==='invalid'||offered.state==='pending'))return result('site-changed',offered.state==='invalid'?'catalog-invalid':'catalog-pending');
    const buttons=state.elements.filter(e=>(e.tagName==='BUTTON'||e.getAttribute('role')==='button')&&visible(e)&&enabled(e)&&context(e,state.elements)&&norm(label(e)??'')==='findhotels');
    if(buttons.length>1)return result('site-changed','submit-ambiguous');stageReason='submit-unavailable';
    if(buttons.length===1){const button=buttons[0]!;const association=common(state.field,button,state.elements);if(!association||!(button instanceof HTMLElement))return result('site-changed','submit-association');
     if(state.elements.some(e=>sensitive(e)&&under(e,association)))return result('site-changed','private-context');if(!formAction(state.field,button))return result('site-changed','form-action');
     // Reacquire catalog and own-filled proof immediately before the only submit.
     if(accepted.provenance==='typed-text'){const rechecked=catalog(state.field,state.elements);if(rechecked.state!=='empty')return result('site-changed',rechecked.state==='invalid'?'catalog-invalid':'catalog-pending');if(ownValue(state.field)!==destination)return result('site-changed','accepted-value');}
     pin();if(Date.now()>=end)throw new Guard('deadline');button.click();return result('submission-acknowledged',null,accepted);
    }
   }
   if(Date.now()>=end)return result('site-changed',stageReason);await wait(end);
  }
 }catch(error){return result(error instanceof Guard&&error.reason==='deadline'?'timeout':error instanceof Guard&&error.reason==='refusal'?error.outcome:'site-changed',error instanceof Guard?error.reason:'read-failed');}
}
