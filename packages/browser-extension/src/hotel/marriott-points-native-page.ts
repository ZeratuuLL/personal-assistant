export type MarriottNativePointsMode='select-points'|'confirm-points'|'submit';
export type MarriottNativePointsPageResult={outcome:'issued'|'confirmed'|'unverified'|'controls-unverified'|'context-changed'|'timeout'};
export function validMarriottNativePointsPageResult(value:unknown,mode:MarriottNativePointsMode):value is MarriottNativePointsPageResult {
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==1||!Object.prototype.hasOwnProperty.call(value,'outcome'))return false;
 const outcome=(value as Record<string,unknown>).outcome;
 return typeof outcome==='string'&&['unverified','controls-unverified','context-changed','timeout',...(mode==='confirm-points'?['confirmed']:['issued'])].includes(outcome)&&['select-points','confirm-points','submit'].includes(mode);
}
// Serialized alone in ISOLATED. Native checked and click only; no field values.
export function marriottNativePointsPage(href:string,deadline:number,mode:MarriottNativePointsMode):MarriottNativePointsPageResult {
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
 const accountContext=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
  const sensitive=(e:Element)=>{
   if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(e.tagName))return false;
   const type=(e.getAttribute('type')??'').toLowerCase(),autocomplete=e.getAttribute('autocomplete')??'';
   return ['password','email'].includes(type)||autocomplete.length>256||autocomplete.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
  };
 const guards=(elements:Element[])=>{
  const sensitiveControls=elements.filter(sensitive),authForms=new Set<Element>();
  for(const e of sensitiveControls){const form=(e as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|HTMLButtonElement).form;if(form)authForms.add(form);}
  const visibleCache=new Map<Element,boolean>(),contextCache=new Map<Element,boolean>();
  const visible=(e:Element):boolean=>{
   if(visibleCache.has(e))return visibleCache.get(e)!;let current:Element|null=e,n=0,ok=true;
   while(current){if(++n>64){ok=false;break;}const style=getComputedStyle(current);if(current.hasAttribute('hidden')||current.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'){ok=false;break;}current=current.parentElement;}
   if(ok&&e.getClientRects().length===0)ok=false;visibleCache.set(e,ok);return ok;
  };
  const publicContext=(e:Element):boolean=>{
   if(contextCache.has(e))return contextCache.get(e)!;let current:Element|null=e,n=0,ok=true;
   while(current){
    if(++n>64||authForms.has(current)||['FOOTER'].includes(current.tagName)){ok=false;break;}
    for(const attr of ['id','name','role','aria-label','data-testid','autocomplete',...(current.tagName==='FORM'?['action']:[])]){const v=current.getAttribute(attr);if(v!==null&&(v.length>512||accountContext.test(v)||/recent|history|saved/i.test(v))){ok=false;break;}}
    const classes=current.getAttribute('class')??'';
    if(classes.length<=2048&&/(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes))ok=false;
    if(!ok)break;current=current.parentElement;
   }contextCache.set(e,ok);return ok;
  };
  return {visible,publicContext,sensitiveControls};
 };
 const original=document;
 const result=(outcome:MarriottNativePointsPageResult['outcome']):MarriottNativePointsPageResult=>({outcome});
 const current=()=>document===original&&['interactive','complete'].includes(document.readyState)&&marriottPublicPriceUrlsEquivalent(href,location.href);
 const expired=()=>!Number.isSafeInteger(deadline)||Date.now()>=deadline;
 try {
  if(expired())return result('timeout');
  if(!['select-points','confirm-points','submit'].includes(mode)||!current())return result('context-changed');
  const expected=new URL(href);if(expected.searchParams.getAll('useRewardsPoints').length!==1||expected.searchParams.get('useRewardsPoints')!=='false')return result('context-changed');
  const controls=[...document.querySelectorAll('input,select,textarea,button')];if(controls.length>6000)return result('controls-unverified');
  const {visible,publicContext}=guards(controls);
  const privateText=/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|member|loyalty|bonvoy|confirmation|payment|receipt|recent|history|saved/i;
  const text=(e:Element):string|null=>{
   if(!visible(e)||!publicContext(e))return null;
   for(const name of ['aria-label','title']){const v=e.getAttribute(name);if(v!==null&&v.trim()!==''){const s=v.replace(/\s+/g,' ').trim();return s.length<=128&&!privateText.test(s)&&!/[<>]|https?:\/\//i.test(s)?s:null;}}
   const queue:Node[]=[e];let raw='',nodes=0;
   while(queue.length){const node=queue.pop()!;if(++nodes>256)return null;
    if(node.nodeType===1){const child=node as Element;if(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','SELECT','TEXTAREA'].includes(child.tagName)||!visible(child)||!publicContext(child))continue;for(let i=child.childNodes.length-1;i>=0;i--)queue.push(child.childNodes[i]!);}
    else if(node.nodeType===3){raw+=node.nodeValue??'';if(raw.length>1024)return null;}
   }const s=raw.replace(/\s+/g,' ').trim();return s.length>0&&s.length<=128&&!privateText.test(s)&&!/[<>]|https?:\/\//i.test(s)?s:null;
  };
  const boxes=controls.filter(e=>e.tagName==='INPUT'&&e.getAttribute('type')==='checkbox'&&e.getAttribute('name')==='useRewardsPoints'&&e.getAttribute('role')==='checkbox'&&e.getAttribute('data-testid')==='checkbox');
  if(boxes.length!==1)return result('controls-unverified');
  const checkbox=boxes[0] as HTMLInputElement;
  const enabled=(e:Element)=>!e.matches(':disabled')&&!e.hasAttribute('disabled')&&e.getAttribute('aria-disabled')!=='true';
  const labels=Array.from(checkbox.labels??[]);
  const label=text(checkbox)??(labels.length===1?text(labels[0]!):null);
  if(!visible(checkbox)||!publicContext(checkbox)||!enabled(checkbox)||label!=='Use Points/Awards')return result('controls-unverified');
  const checked=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked')?.get;
  if(!checked)return result('controls-unverified');
  const selected=checked.call(checkbox)===true;
  if(mode==='confirm-points'){if(expired())return result('timeout');if(!current())return result('context-changed');return result(selected?'confirmed':'unverified');}
  let target:HTMLElement=checkbox;
  if(mode==='select-points'){if(selected)return result('controls-unverified');}
  else {
   if(!selected)return result('controls-unverified');
   const buttons=controls.filter(e=>e.tagName==='BUTTON'&&e.getAttribute('type')==='button'&&e.getAttribute('data-testid')==='shop-FindBtn');
   if(buttons.length!==1)return result('controls-unverified');
   const button=buttons[0] as HTMLButtonElement;if(!visible(button)||!publicContext(button)||!enabled(button)||text(button)!=='Update Search')return result('controls-unverified');target=button;
  }
  if(!current())return result('context-changed');
  if(mode==='submit'&&checked.call(checkbox)!==true)return result('controls-unverified');
  if(expired())return result('timeout');
  try{HTMLElement.prototype.click.call(target);}catch{return result('unverified');}
  return result('issued');
 }catch{return result('controls-unverified');}
}
