import type {HyattLoginFormShape,HyattFieldEvidence,HyattShapeCount} from './hyatt-bootstrap-protocol.js';
// `submit-unavailable`: the form was filled but its submit never became
// enabled within the bounded wait; values were cleared and nothing was clicked.
export type HyattRecoveryPageState='ready'|'submitted'|'submit-unavailable'|'challenge'|'credential-rejected'|'access-denied'|'unknown-page';

// Serialized into one pinned, owned, top-level Hyatt document; self-contained,
// with no runtime closure. `shape` (credential-free, read-only), `inspect` and
// `fill-submit` run the identical recognition below. Credential values stay
// within this invocation and are never returned or stored.
//
// Recognition, per field, over the exact canonical public phrases:
// - a visible <label> whose normalized visible text (innerText, with a
//   textContent fallback) equals the phrase, or starts with it at an explicit
//   word boundary; its control is `label.control` (for=) or the nested input
// - an input whose own accessible name (aria-label, or aria-labelledby text)
//   equals the phrase
// Each strategy's controls must be visible inputs of the field's type. All
// valid controls are deduplicated; more than one distinct control is a
// conflict and refuses. No autocomplete, name, id, placeholder or position is
// used to match. The submit control must be a submit-type <button> (the
// default type counts) or <input type=submit> in the same form named "Sign In".
//
// Readiness is split. `ready` (shape and inspect) is structural: safe to fill,
// and it does not require the submit to be enabled, because the site may enable
// it only after input. Before the single click, `fill-submit` polls every 100 ms
// for at most 2 s. Each poll requires no notice, the same controls, button and
// form, and the written values, then waits for the site to enable the button.
// The page's button is never enabled by this code and no other submit path is
// used. Any failure clears the values and does not click.
export async function hyattRecoveryPage(action:'shape'|'inspect'|'fill-submit'|'clear',credential?:{username:string;lastName:string;password:string}):Promise<HyattRecoveryPageState|HyattLoginFormShape> {
 let username:HTMLInputElement|undefined,lastName:HTMLInputElement|undefined,password:HTMLInputElement|undefined,submitted=false;
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const trusted=()=>{
  if(window!==window.top||location.origin!=='https://www.hyatt.com'||location.pathname!=='/en-US/member/sign-in/traditional')return false;
  try{const url=new URL(location.href);return [...url.searchParams.keys()].length===1&&url.searchParams.get('returnUrl')==='https://www.hyatt.com';}catch{return false;}
 };
 const set=(input:HTMLInputElement,value:string)=>{
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
  if(!setter)throw Error();Reflect.apply(setter,input,[value]);
  input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
 };
 const pageState=():'challenge'|'credential-rejected'|'access-denied'|null=>{
  const notices=[...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible);
  const text=notices.map(element=>(element.textContent??'').replace(/\s+/g,' ').trim());
  if(text.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))return 'access-denied';
  if([...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible)||text.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))return 'challenge';
  if(text.some(value=>/^(?:The information you entered (?:does not match|is incorrect)|Invalid (?:credentials|membership number|username|password)|We (?:could not|couldn't) sign you in)(?:[.!:]|$)/i.test(value)))return 'credential-rejected';
  return null;
 };
 const normalize=(value:string)=>value.replace(/\s+/g,' ').trim().replace(/^[*:\s]+|[*:\s]+$/g,'');
 // Visible text first; textContent remains as a fallback for required/help markup.
 const texts=(element:Element)=>{const inner=(element as HTMLElement).innerText;return [...(typeof inner==='string'?[inner]:[]),element.textContent??''].map(normalize);};
 const exact=(value:string,phrase:string)=>value.toLowerCase()===phrase.toLowerCase();
 const prefix=(value:string,phrase:string)=>{const a=value.toLowerCase(),b=phrase.toLowerCase();return a.startsWith(b)&&(a.length===b.length||!/[a-z0-9]/.test(a.charAt(b.length)));};
 const count=(n:number):HyattShapeCount=>n===0?'none':n===1?'one':'many';
 const sameOrigin=(raw:string|null)=>{try{return new URL(raw||location.href,document.baseURI).origin==='https://www.hyatt.com';}catch{return false;}};
 const ownTarget=(raw:string|null)=>!raw||raw==='_self';
 type Kind='username'|'lastName'|'password';
 const fields:Record<Kind,{phrase:string;types:string[];token:string}>={
  username:{phrase:'Membership Number or Username',types:['text','email','tel'],token:'username'},
  lastName:{phrase:'Last Name / Surname',types:['text'],token:'family-name'},
  password:{phrase:'Password',types:['password'],token:'current-password'},
 };
 const typeClass=(input:HTMLInputElement):HyattFieldEvidence['type']=>{const t=String(input.type).toLowerCase();return (['text','email','tel','password'] as const).find(value=>value===t)??'other';};
 const ariaName=(input:Element):string|null=>{
  const direct=input.getAttribute('aria-label');if(direct!==null&&direct.trim())return normalize(direct);
  const ids=(input.getAttribute('aria-labelledby')??'').split(/\s+/).filter(Boolean);if(!ids.length)return null;
  return normalize(ids.map(id=>document.getElementById(id)?.textContent??'').join(' '));
 };
 const field=(kind:Kind)=>{
  const {phrase,types,token}=fields[kind];
  const labels=[...document.querySelectorAll<HTMLLabelElement>('label')].filter(visible);
  const exactLabels=labels.filter(label=>texts(label).some(value=>exact(value,phrase)));
  const prefixLabels=labels.filter(label=>texts(label).some(value=>prefix(value,phrase)));
  const resolve=(label:HTMLLabelElement)=>{const control=label.control??label.querySelector('input');return control instanceof HTMLInputElement&&visible(control)?{control,via:label.getAttribute('for')?'for' as const:'nested' as const}:undefined;};
  const fromLabels=(list:HTMLLabelElement[])=>list.flatMap(label=>{const value=resolve(label);return value?[value]:[];});
  const inputs=[...document.querySelectorAll<HTMLInputElement>('input')].filter(visible);
  const aria=inputs.filter(input=>{const name=ariaName(input);return name!==null&&exact(name,phrase);});
  const exactControls=fromLabels(exactLabels),prefixControls=fromLabels(prefixLabels);
  const semantic=[...new Set([...exactControls.map(value=>value.control),...prefixControls.map(value=>value.control),...aria])];
  const valid=semantic.filter(input=>types.includes(String(input.type).toLowerCase()));
  let control:HTMLInputElement|undefined,matchedBy:HyattFieldEvidence['matchedBy']='none';
  if(valid.length>1)matchedBy='conflict';
  else if(valid.length===1){control=valid[0]!;matchedBy=exactControls.some(value=>value.control===control)?'label-exact':prefixControls.some(value=>value.control===control)?'label-prefix':'aria';}
  // Describe the single semantic candidate even when its type made it invalid.
  const described=control??(semantic.length===1?semantic[0]:undefined);
  const via=described?([...exactControls,...prefixControls].find(value=>value.control===described)?.via??'aria'):'none';
  const evidence:HyattFieldEvidence={labelExact:count(exactLabels.length),labelPrefix:count(prefixLabels.length),ariaExact:count(aria.length),
   autocomplete:count(inputs.filter(input=>(input.getAttribute('autocomplete')??'').toLowerCase().split(/\s+/).includes(token)).length),
   control:via,type:described?typeClass(described):'none',matchedBy};
  return {control,evidence};
 };
 // The single recognition used by shape, inspect and fill.
 const recognize=()=>{
  const user=field('username'),surname=field('lastName'),pass=field('password');
  const forms=[user.control?.form??null,surname.control?.form??null,pass.control?.form??null];
  const form=forms[0]&&forms.every(value=>value===forms[0])?forms[0]:null;
  const buttonForm=form??pass.control?.form??null;
  const effective=buttonForm?[...buttonForm.querySelectorAll<HTMLElement>('button,input')].filter(element=>visible(element)&&(element instanceof HTMLButtonElement?element.type==='submit':element instanceof HTMLInputElement&&element.type==='submit')):[];
  const named=(element:HTMLElement,useText:boolean)=>useText?(element instanceof HTMLInputElement?[normalize(element.value)]:texts(element)).some(value=>exact(value,'Sign In')):(()=>{const name=ariaName(element);return name!==null&&exact(name,'Sign In');})();
  const textExact=effective.filter(element=>named(element,true)),ariaExact=effective.filter(element=>named(element,false));
  const buttons=[...new Set([...textExact,...ariaExact])];
  const button=buttons.length===1?buttons[0] as HTMLButtonElement|HTMLInputElement:undefined;
  const controls=[user.control,surname.control,pass.control];
  const fieldsDisabled=controls.some(input=>!!input&&(input.disabled||input.readOnly||input.matches(':disabled')));
  const passwordInputs=[...document.querySelectorAll('input[type="password"]')].filter(visible).length;
  const distinct=controls.every(Boolean)&&new Set(controls).size===3;
  // Structural readiness: everything except the submit's enabled state.
  const ready=distinct&&!!form&&visible(form)&&!!button&&!!user.control&&!!surname.control&&!!pass.control&&button.form===form&&!fieldsDisabled&&passwordInputs===1&&
   sameOrigin(form.getAttribute('action'))&&ownTarget(form.getAttribute('target'))&&sameOrigin(button.getAttribute('formaction')||form.getAttribute('action'))&&ownTarget(button.getAttribute('formtarget'))&&
   (!!form.getAttribute('target')||ownTarget(document.querySelector('base[target]')?.getAttribute('target')??null));
  const shape:HyattLoginFormShape={trusted:true,notice:pageState()??'none',username:user.evidence,lastName:surname.evidence,password:pass.evidence,passwordInputs:count(passwordInputs),
   submit:{typeAttr:count(buttonForm?[...buttonForm.querySelectorAll('button[type="submit"],input[type="submit"]')].filter(visible).length:0),effective:count(effective.length),textExact:count(textExact.length),ariaExact:count(ariaExact.length),matched:count(buttons.length),disabled:!!button&&(button.disabled||button.matches(':disabled'))},
   passwordInForm:!!pass.control?.form,sameForm:!!form,fieldsDisabled,ready:ready&&!pageState()};
  return {ready,shape,user:user.control,surname:surname.control,pass:pass.control,button,form};
 };
 const none:HyattFieldEvidence={labelExact:'none',labelPrefix:'none',ariaExact:'none',autocomplete:'none',control:'none',type:'none',matchedBy:'none'};
 try{
  if(!trusted()){
   if(action==='shape')return {trusted:false,notice:'none',username:none,lastName:none,password:none,passwordInputs:'none',submit:{typeAttr:'none',effective:'none',textExact:'none',ariaExact:'none',matched:'none',disabled:false},passwordInForm:false,sameForm:false,fieldsDisabled:false,ready:false};
   return 'unknown-page';
  }
  if(action==='shape')return recognize().shape;
  if(action==='clear'){
   for(const input of document.querySelectorAll<HTMLInputElement>('input[type="password"]'))if(visible(input)&&!input.disabled&&!input.readOnly)set(input,'');
   return 'ready';
  }
  const state=pageState();if(state)return state;
  if(action!=='inspect'&&action!=='fill-submit')return 'unknown-page';
  const first=recognize();if(!first.ready||!first.user||!first.surname||!first.pass||!first.button||!first.form)return 'unknown-page';
  const {user,surname,pass,button,form}=first;
  const stable=()=>{if(!trusted()||pageState())return false;const now=recognize();return now.ready&&now.user===user&&now.surname===surname&&now.pass===pass&&now.button===button&&now.form===form;};
  if(!stable())return 'unknown-page';
  if(action==='inspect')return 'ready';
  if(!credential||typeof credential.username!=='string'||credential.username.length<1||credential.username.length>1024||typeof credential.lastName!=='string'||credential.lastName.length<1||credential.lastName.length>1024||typeof credential.password!=='string'||credential.password.length<1||credential.password.length>4096)return 'unknown-page';
  username=user;lastName=surname;password=pass;set(username,credential.username);
  if(!stable()||username.value!==credential.username)return pageState()??'unknown-page';set(lastName,credential.lastName);
  if(!stable()||username.value!==credential.username||lastName.value!==credential.lastName)return pageState()??'unknown-page';set(password,credential.password);
  if(!stable()||username.value!==credential.username||lastName.value!==credential.lastName||password.value!==credential.password)return pageState()??'unknown-page';
  // Bounded wait for the site to enable its own submit; nothing is re-filled.
  const deadline=Date.now()+2000;
  for(;;){
   const notice=pageState();if(notice)return notice;
   if(!stable()||username.value!==credential.username||lastName.value!==credential.lastName||password.value!==credential.password)return 'unknown-page';
   if(Date.now()>=deadline)return 'submit-unavailable';
   if(!button.disabled&&!button.matches(':disabled'))break;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  submitted=true;HTMLElement.prototype.click.call(button);return 'submitted';
 }catch{
  if(action==='shape')return {trusted:false,notice:'none',username:none,lastName:none,password:none,passwordInputs:'none',submit:{typeAttr:'none',effective:'none',textExact:'none',ariaExact:'none',matched:'none',disabled:false},passwordInForm:false,sameForm:false,fieldsDisabled:false,ready:false};
  return 'unknown-page';
 }
 finally{
  if(!submitted){try{if(username?.isConnected)set(username,'');if(lastName?.isConnected)set(lastName,'');if(password?.isConnected)set(password,'');}catch{}}
  if(credential){credential.username='';credential.lastName='';credential.password='';}
  username=undefined;lastName=undefined;password=undefined;
 }
}
