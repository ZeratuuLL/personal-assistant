import type {MarriottFormShape} from './recovery-protocol.js';
// `submit-unavailable`: both fields were filled but the site never enabled the
// same button within the wait; nothing was clicked and the fields were cleared.
export type MarriottRecoveryPageState='ready'|'submitted'|'submit-unavailable'|'challenge'|'credential-rejected'|'access-denied'|'unknown-page';

// Read-only, credential-free shape of the pinned sign-in form, serialized alone.
// Same checks in the same order as `inspect` below; the reason is the first one
// that fails. Only counts, booleans and fixed reasons leave the page: never an
// input value, label text, URL or attribute value. Nothing is written, focused,
// clicked or dispatched.
export function marriottRecoveryShape(href:string):MarriottFormShape {
 const shape:MarriottFormShape={reason:'untrusted',forms:'none',usernameText:'none',usernameEmail:'none',usernameOther:'none',passwords:'none',submits:'none',signInSubmits:'none',usernameDisabled:false,passwordDisabled:false,submitDisabled:false,actionSameOrigin:false,targetOwn:false};
 const count=(value:number)=>value===0?'none' as const:value===1?'one' as const:'many' as const;
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const normalize=(value:string)=>(value??'').replace(/\s+/g,' ').trim();
 try{
  const trusted=()=>{try{const url=new URL(href);return window===window.top&&location.href===href&&url.origin==='https://www.marriott.com'&&url.pathname==='/sign-in.mi'&&!url.username&&!url.password&&!url.search&&!url.hash;}catch{return false;}};
  if(!trusted())return shape;
  const notices=[...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible).map(element=>normalize(element.textContent??''));
  if(notices.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)||/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)||/(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i.test(value))||
   [...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible))return {...shape,reason:'notice'};
  const forms=[...document.querySelectorAll<HTMLFormElement>('form')].filter(form=>visible(form)&&[...form.querySelectorAll('input[type="password"]')].some(visible));
  shape.forms=count(forms.length);if(forms.length!==1)return {...shape,reason:forms.length===0?'forms-none':'forms-many'};
  const form=forms[0]!,inputs=[...form.querySelectorAll<HTMLInputElement>('input')].filter(visible);
  const texts=inputs.filter(input=>input.matches('input[type="text"]')),emails=inputs.filter(input=>input.type==='email');
  const others=inputs.filter(input=>!input.matches('input[type="text"]')&&!['email','password','hidden','submit','button','checkbox','radio','image','reset','file'].includes(input.type));
  const passwords=[...form.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible);
  const submits=[...form.querySelectorAll<HTMLElement>('button[type="submit"],input[type="submit"]')].filter(visible);
  const signIn=submits.filter(element=>/^sign in$/i.test(normalize(element instanceof HTMLInputElement?element.value:element.textContent??'')));
  Object.assign(shape,{usernameText:count(texts.length),usernameEmail:count(emails.length),usernameOther:count(others.length),passwords:count(passwords.length),submits:count(submits.length),signInSubmits:count(signIn.length)});
  const sameOrigin=(raw:string|null)=>{try{return new URL(raw||location.href,document.baseURI).origin==='https://www.marriott.com';}catch{return false;}};
  const ownTarget=(raw:string|null)=>!raw||raw==='_self';
  const username=texts.length===1?texts[0]!:undefined,password=passwords.length===1?passwords[0]!:undefined,button=signIn.length===1?signIn[0]!:undefined;
  shape.usernameDisabled=!!username&&(username.disabled||username.readOnly||username.matches(':disabled'));shape.passwordDisabled=!!password&&(password.disabled||password.readOnly||password.matches(':disabled'));shape.submitDisabled=!!button&&button.matches(':disabled');
  shape.actionSameOrigin=sameOrigin(form.getAttribute('action'))&&(!button||sameOrigin(button.getAttribute('formaction')||form.getAttribute('action')));
  shape.targetOwn=ownTarget(form.getAttribute('target'))&&(!button||ownTarget(button.getAttribute('formtarget')));
  if(!username)return {...shape,reason:'username-count'};if(!password)return {...shape,reason:'password-count'};if(!button)return {...shape,reason:'submit-count'};
  if(!username.isConnected||!password.isConnected||!button.isConnected||username.form!==form||password.form!==form||(button as HTMLButtonElement).form!==form)return {...shape,reason:'detached'};
  if(shape.usernameDisabled||shape.passwordDisabled)return {...shape,reason:'field-disabled'};
  if(shape.submitDisabled)return {...shape,reason:'submit-disabled'};
  if(!shape.actionSameOrigin)return {...shape,reason:'action-foreign'};
  if(!shape.targetOwn)return {...shape,reason:'target-foreign'};
  return {...shape,reason:'ready'};
 }catch{return {...shape,reason:'read-failed'};}
}

// Serialized into one pinned, owned Marriott sign-in document. Credential
// values stay inside this invocation. Only fields this invocation wrote are
// cleared on a non-submit path; inspect and refused fills leave the page's own
// values and events untouched. The credential argument is always scrubbed.
// v4: readiness is structural. A disabled "Sign In" button does not block
// inspect or the fill; after both values match, the page's own enabling of the
// same button is awaited for at most 1500ms, then exactly one click or none.
// `expiry` (fill-submit only) is the caller's absolute submission deadline in
// epoch ms. It is checked before and after every write, on every poll and
// immediately before the click, so a late-running script can never click.
export async function marriottRecoveryPage(href:string,action:'inspect'|'fill-submit'|'clear',credential?:{username:string;password:string},expiry?:number):Promise<MarriottRecoveryPageState> {
 let submitted=false;const touched:HTMLInputElement[]=[],capturedDocument=document;
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 const trusted=()=>{try{const url=new URL(href);return document===capturedDocument&&window===window.top&&location.href===href&&url.origin==='https://www.marriott.com'&&url.pathname==='/sign-in.mi'&&!url.username&&!url.password&&!url.search&&!url.hash;}catch{return false;}};
 const set=(input:HTMLInputElement,value:string)=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(!setter)throw Error();Reflect.apply(setter,input,[value]);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));};
 const pageState=():'challenge'|'credential-rejected'|'access-denied'|null=>{
  const normalize=(value:string)=>(value??'').replace(/\s+/g,' ').trim(),notices=[...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible).map(element=>normalize(element.textContent??''));
  if(notices.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))return 'access-denied';
  if([...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible)||notices.some(value=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))return 'challenge';
  if(notices.some(value=>/(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i.test(value)))return 'credential-rejected';
  return null;
 };
 try{
  if(!trusted())return 'unknown-page';if(action==='clear'){for(const input of document.querySelectorAll<HTMLInputElement>('input[type="password"]'))if(visible(input)&&!input.disabled&&!input.readOnly)set(input,'');return 'ready';}
  const state=pageState();if(state)return state;
  type Controls={form:HTMLFormElement;username:HTMLInputElement;password:HTMLInputElement;button:HTMLElement};
  // Resolved from scratch each time: exactly one visible password form with one
  // visible text username, one password and one exact "Sign In" submit.
  const resolve=():Controls|null=>{
   const forms=[...document.querySelectorAll<HTMLFormElement>('form')].filter(form=>visible(form)&&[...form.querySelectorAll('input[type="password"]')].some(visible));if(forms.length!==1)return null;
   const form=forms[0]!,texts=[...form.querySelectorAll<HTMLInputElement>('input[type="text"]')].filter(visible),passwords=[...form.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible),buttons=[...form.querySelectorAll<HTMLElement>('button[type="submit"],input[type="submit"]')].filter(element=>visible(element)&&/^sign in$/i.test((element instanceof HTMLInputElement?element.value:element.textContent??'').replace(/\s+/g,' ').trim()));
   return texts.length===1&&passwords.length===1&&buttons.length===1?{form,username:texts[0]!,password:passwords[0]!,button:buttons[0]!}:null;
  };
  // The effective submission (button formaction over form action; empty means
  // the document URL), resolved against the current base URI, and the effective
  // target (button formtarget, then form target, then an inherited <base target>).
  // Never returned or logged.
  const effective=(controls:Controls):{action:string;target:string}|null=>{
   try{
    const {form,button}=controls,override=button.getAttribute('formaction'),raw=override!==null?override:form.getAttribute('action');
    const url=new URL(raw||location.href,document.baseURI);if(url.origin!=='https://www.marriott.com')return null;
    const base=[...document.querySelectorAll('base[target]')][0],target=(button.getAttribute('formtarget')??form.getAttribute('target')??base?.getAttribute('target')??'').toLowerCase();
    return target===''||target==='_self'?{action:url.href,target:'_self'}:null;
   }catch{return null;}
  };
  const editable=(input:HTMLInputElement)=>!input.disabled&&!input.readOnly&&!input.matches(':disabled');
  // Structural safety only, never submit readiness: same document and route, no
  // notice, the freshly resolved unique controls are the captured nodes, both
  // fields editable (including fieldset inheritance), and the effective action and
  // own target exactly equal to those captured at the start.
  type Captured=Controls&{action:string;target:string};
  const structural=(captured:Captured)=>{
   if(!trusted()||pageState())return false;
   const current=resolve();if(!current||current.form!==captured.form||current.username!==captured.username||current.password!==captured.password||current.button!==captured.button)return false;
   const {form,username,password,button}=captured,now=effective(captured);
   return username.form===form&&password.form===form&&(button as HTMLButtonElement).form===form&&editable(username)&&editable(password)&&!!now&&now.action===captured.action&&now.target===captured.target;
  };
  const enabled=(button:HTMLElement)=>!button.matches(':disabled')&&button.getAttribute('aria-disabled')!=='true';
  const resolved=resolve(),initial=resolved&&effective(resolved);if(!resolved||!initial)return 'unknown-page';
  const captured:Captured={...resolved,...initial};if(!structural(captured))return 'unknown-page';
  if(action==='inspect')return 'ready';
  if(action!=='fill-submit'||!credential||typeof credential.username!=='string'||credential.username.length<1||credential.username.length>1024||typeof credential.password!=='string'||credential.password.length<1||credential.password.length>4096)return 'unknown-page';
  // The shared absolute expiry: absent, invalid, past or implausibly far is
  // refused before any write. Every later step re-checks it.
  if(typeof expiry!=='number'||!Number.isSafeInteger(expiry)||expiry<=Date.now()||expiry-Date.now()>4000)return 'unknown-page';
  const live=()=>Date.now()<expiry;
  const {username,password,button}=captured,filled=()=>username.value===credential.username&&password.value===credential.password;
  // Mark before writing so a write that throws part-way is still cleaned up.
  if(!live())return 'unknown-page';
  touched.push(username);set(username,credential.username);if(!live())return 'submit-unavailable';if(!structural(captured)||username.value!==credential.username)return pageState()??'unknown-page';
  if(!live())return 'submit-unavailable';
  touched.push(password);set(password,credential.password);if(!live())return 'submit-unavailable';if(!structural(captured)||!filled())return pageState()??'unknown-page';
  // Bounded wait for the site to enable the same button: min(1500ms, expiry).
  // The deadline is checked before readiness on every poll.
  const deadline=Math.min(Date.now()+1500,expiry);
  for(;;){
   if(Date.now()>=deadline)return 'submit-unavailable';
   if(!structural(captured)||!filled())return pageState()??'unknown-page';
   if(enabled(button))break;
   await new Promise<void>(resolve=>setTimeout(resolve,Math.max(1,Math.min(100,deadline-Date.now()))));
  }
  // Immediately before the single click, everything is checked once more, and
  // the deadline again after that (possibly slow) final structural read.
  if(Date.now()>=deadline)return 'submit-unavailable';
  if(!structural(captured)||!filled()||!enabled(button))return pageState()??'unknown-page';
  if(Date.now()>=deadline)return 'submit-unavailable';
  submitted=true;HTMLElement.prototype.click.call(button);return 'submitted';
 }catch{return 'unknown-page';}
 finally{if(!submitted)for(const input of touched){try{if(input.isConnected)set(input,'');}catch{}}if(credential){credential.username='';credential.password='';}}
}
