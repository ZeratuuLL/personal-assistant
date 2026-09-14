export type HiltonRecoveryPageState='ready'|'submitted'|'challenge'|'access-denied'|'unknown-page';

// Serialized only into the top-level pinned ISOLATED document. The credential is
// used by this one invocation and is never put in a page-global object or result.
export function hiltonRecoveryPage(action:'inspect'|'fill-submit'|'clear',credential?:{username:string;password:string}):HiltonRecoveryPageState {
 let username:HTMLInputElement|undefined,password:HTMLInputElement|undefined,submitted=false;
 const visible=(e:Element)=>e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const trusted=()=>window===window.top&&location.origin==='https://www.hilton.com'&&location.pathname==='/en/hilton-honors/login/';
 const set=(input:HTMLInputElement,value:string)=>{
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
  if(!setter)throw Error();Reflect.apply(setter,input,[value]);
  input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
 };
 const pageState=():'challenge'|'access-denied'|null=>{
  const notices=[...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible);
  if(document.title==='Hilton Page Reference Code'||notices.some(e=>/^(?:Access Denied|SOMETHING WENT WRONG)$/i.test((e.textContent??'').trim())))return 'access-denied';
  if([...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible)||notices.some(e=>/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check)(?:[.!:]|$)/i.test((e.textContent??'').trim())))return 'challenge';
  return null;
 };
 try{
  if(!trusted())return 'unknown-page';
  if(action==='clear'){
   for(const input of document.querySelectorAll<HTMLInputElement>('input[name="password"][type="password"]'))if(visible(input)&&!input.disabled&&!input.readOnly)set(input,'');
   return 'ready';
  }
  const state=pageState();if(state)return state;
  if(action!=='inspect'&&action!=='fill-submit')return 'unknown-page';
  const sameOrigin=(raw:string|null)=>{try{return new URL(raw||location.href,document.baseURI).origin==='https://www.hilton.com';}catch{return false;}};
  const ownTarget=(raw:string|null)=>!raw||raw==='_self';
  const forms=[...document.querySelectorAll<HTMLFormElement>('form')].filter(form=>visible(form)&&!!form.querySelector('input[name="username"][type="text"]'));
  if(forms.length!==1)return 'unknown-page';
  const form=forms[0]!;
  const find=()=>{
   if(!trusted()||pageState()||!visible(form)||!sameOrigin(form.getAttribute('action'))||!ownTarget(form.getAttribute('target')))return null;
   // A base target also governs an otherwise target-less form.
   if(!form.getAttribute('target')&&!ownTarget(document.querySelector('base[target]')?.getAttribute('target')??null))return null;
   const users=[...form.querySelectorAll<HTMLInputElement>('input[name="username"][type="text"]')].filter(visible);
   const passwords=[...form.querySelectorAll<HTMLInputElement>('input[name="password"][type="password"]')].filter(visible);
   const buttons=[...form.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].filter(e=>visible(e)&&(e.getAttribute('aria-label')??e.textContent??'').trim()==='Sign In');
   if(users.length!==1||passwords.length!==1||buttons.length!==1||[...document.querySelectorAll('input[type="password"]')].filter(visible).length!==1)return null;
   const user=users[0]!,pass=passwords[0]!,button=buttons[0]!;
   if(user.form!==form||pass.form!==form||button.form!==form||user.disabled||user.readOnly||pass.disabled||pass.readOnly||button.disabled||user.matches(':disabled')||pass.matches(':disabled')||button.matches(':disabled'))return null;
   if(!sameOrigin(button.getAttribute('formaction')||form.getAttribute('action'))||!ownTarget(button.getAttribute('formtarget')))return null;
   if([...document.querySelectorAll<HTMLFormElement>('form')].filter(f=>visible(f)&&!!f.querySelector('input[name="username"][type="text"]')).length!==1)return null;
   return {user,pass,button};
  };
  const elements=find();if(!elements)return 'unknown-page';
  if(action==='inspect')return 'ready';
  if(!credential||typeof credential.username!=='string'||!credential.username||credential.username.length>1024||typeof credential.password!=='string'||!credential.password||credential.password.length>4096)return 'unknown-page';
  username=elements.user;password=elements.pass;
  const stable=()=>{const current=find();return !!current&&current.user===username&&current.pass===password&&current.button===elements.button;};
  if(!stable())return 'unknown-page';set(username,credential.username);
  if(!stable()||username.value!==credential.username)return pageState()??'unknown-page';set(password,credential.password);
  if(!stable()||username.value!==credential.username||password.value!==credential.password)return pageState()??'unknown-page';
  // Native click preserves the site's ordinary submit handler and validation.
  submitted=true;HTMLElement.prototype.click.call(elements.button);return 'submitted';
 }catch{return 'unknown-page';}
 finally{
  if(!submitted){try{if(username?.isConnected)set(username,'');if(password?.isConnected)set(password,'');}catch{}}
  if(credential){credential.username='';credential.password='';}
  username=undefined;password=undefined;
 }
}
