import type {PageState,FormShape,PageStructure,StructureControl} from './account-protocol.js';
import type {PageAction,PageInspection} from './account-page.js';

// Alaska's sign-in pages, serialized into the owned tab's isolated world: no module
// variables, no arbitrary selectors. The recognised states follow the semantics the
// managed browser used (alaska-session.ts and the worker's recovery form rules):
// a single same-origin form with standard username/current-password fields and one
// submit control. The Remember-me control is never read for its value, set, cleared
// or clicked: only the username, the password and the one submit control are touched.
export function alaskaAccountPage(operation:PageAction|'inspect-shape',credential?:{username:string;password:string}|null):PageState|PageInspection {
 const origins=['https://www.alaskaair.com','https://auth0.alaskaair.com'];
 const visible=(e:Element):boolean=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
 const text=(e:Element):string=>(e.textContent??'').replace(/\s+/g,' ').trim();
 const all=<T extends Element>(selector:string,scope:ParentNode=document):T[]=>[...scope.querySelectorAll<T>(selector)].filter(visible);
 const usernameSelector='input[autocomplete="username"]';
 const passwordSelector='input[type="password"][autocomplete="current-password"]';
 const submitName=/^(?:sign in|log in|continue)$/i;
 const shape=(providerError:FormShape['providerError']):FormShape|null=>{
  if(!origins.includes(location.origin))return null;
  const users=all<HTMLInputElement>(usernameSelector),passwords=all<HTMLInputElement>(passwordSelector),anyPasswords=all<HTMLInputElement>('input[type="password"]');
  const submits=all<HTMLButtonElement|HTMLInputElement>('button,input[type="submit"]').filter(e=>!e.closest('[aria-hidden="true"]')&&submitName.test(e instanceof HTMLInputElement?e.value:text(e)));
  return {
   usernameSelector:users.length>1?'multiple':users.length===1?'matched':'absent',
   passwordSelector:passwords.length>1?'multiple':passwords.length===1?'matched':anyPasswords.length?'type-only':'absent',
   submit:submits.length>1?'multiple':submits.length===0?'missing':submits[0]!.disabled?'disabled':'ready',
   requiredInvalid:Math.min(8,all<HTMLInputElement>('input[aria-invalid="true"]').length),providerError,
  };
 };
 const action=operation==='inspect-shape'?'inspect':operation;
 const state=():PageState=>{
  if(!origins.includes(location.origin))return 'unknown';
  const alerts=all('[role="alert"],[aria-live="assertive"],[aria-live="polite"],.error,.ulp-input-error-message').map(text).join(' ').slice(0,8000);
  const page=(document.body?.innerText??document.body?.textContent??'').slice(0,20000);
  if(all('input[autocomplete="one-time-code"],input[name="otp"],input[name="code"],#capInput,iframe[title*="captcha" i],iframe[title*="challenge" i]').length||
     /verify (?:your identity|you(?:'|’)re human)|confirm you(?:'|’)re human|enter (?:the )?(?:verification|security) code/i.test(alerts+' '+page))return 'verification-required';
  if(/(?:wrong|incorrect|invalid) (?:email|username) or password|your password is incorrect/i.test(alerts))return 'credential-rejected';
  if(/something went wrong|we(?:'|’)re unable to log you in/i.test(alerts))return 'site-error';
  const controls=(pattern:RegExp)=>all<HTMLElement>('button,a,[role="button"]').filter(e=>pattern.test(text(e)));
  const logout=controls(/^(?:sign out|log out)$/i),signIn=controls(/^sign in$/i);
  if(action==='sign-out'){
   if(logout.length!==1)return 'unknown';
   const e=logout[0]!;
   if(e instanceof HTMLAnchorElement&&new URL(e.href,location.href).origin!==location.origin)return 'unknown';
   e.click();return 'submitted';
  }
  const users=all<HTMLInputElement>(usernameSelector),passwords=all<HTMLInputElement>(passwordSelector);
  if(users.length>1||passwords.length>1||all('input[type="password"]').length!==passwords.length)return 'unknown';
  const user=users[0],password=passwords[0],target=password??user;
  if(!target){
   if(action==='open-login'||action==='identifier'||action==='password')return 'unknown';
   if(logout.length===1&&signIn.length===0)return 'signed-in';
   return signIn.length?'login-entry':'unknown';
  }
  if(action==='open-login')return 'unknown';
  if(password?.disabled||password?.readOnly||user?.disabled||user?.readOnly)return 'unknown';
  const form=target.form;
  if(!form||!visible(form)||!origins.includes(new URL(form.action||location.href,location.href).origin)||form.target&&form.target!=='_self')return 'unknown';
  if(password&&user&&password.form!==user.form)return 'unknown';
  if(form.querySelector('input[autocomplete="new-password"]')||/create (?:an )?account|reset password|change password/i.test(form.getAttribute('aria-label')??''))return 'unknown';
  // The live sign-in form (observed on auth0.alaskaair.com/u/login) carries a second,
  // accessibility-hidden submit of the same name for the Enter key. Only the control
  // a person sees and can reach counts; exactly one must remain.
  const submits=all<HTMLButtonElement|HTMLInputElement>('button,input[type="submit"]',form).filter(e=>!e.disabled&&!e.closest('[aria-hidden="true"]')&&submitName.test(e instanceof HTMLInputElement?e.value:text(e)));
  if(submits.length!==1)return 'unknown';
  // Both fields in one form is 'credentials': the identifier is typed with the password.
  const current:PageState=password?(user?'credentials':'password'):'identifier';
  if(action==='inspect')return current;
  if((action==='password'&&!password)||(action==='identifier'&&password)||action==='select-account'||!credential)return 'unknown';
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
  if(!setter)return 'unknown';
  const fill=(input:HTMLInputElement,value:string)=>{setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));};
  if(user)fill(user,credential.username);
  if(action==='password')fill(password!,credential.password);
  submits[0]!.click();return 'submitted';
 };
 const result=state();
 if(operation!=='inspect-shape')return result;
 return {state:result,formShape:shape(result==='credential-rejected'?'credential-rejected':result==='site-error'?'site-error':result==='verification-required'?'verification':'none')};
}

// Alaska's account identity is a server value: personId from the same-origin
// /search/__data.json, exactly as the managed browser read it. Runs in the page's
// main world on www.alaskaair.com; elsewhere it reports unavailable. The value
// stays inside the extension, where it is compared with the salted proofs.
export async function alaskaIdentity():Promise<{state:'authenticated';identity:string}|{state:'signed-out'|'unavailable'}> {
 if(location.origin!=='https://www.alaskaair.com')return {state:'unavailable'};
 let text='';
 try{
  const response=await fetch('/search/__data.json',{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
  if(response.status!==200)return {state:'unavailable'};
  text=await response.text();
 }catch{return {state:'unavailable'};}
 try{
  if(text.length>2_000_000)return {state:'unavailable'};
  const data:unknown=JSON.parse(text.split('\n')[0]!);
  if(!data||typeof data!=='object'||!('nodes' in data)||!Array.isArray(data.nodes))return {state:'unavailable'};
  const tables=data.nodes.map((n:{data?:unknown}|null)=>n?.data).filter((t:unknown)=>Array.isArray(t)&&t[0]&&typeof t[0]==='object'&&Object.hasOwn(t[0],'user'));
  if(tables.length!==1)return {state:'unavailable'};
  const table=tables[0] as unknown[];
  const read=(ref:unknown):unknown=>{if(typeof ref!=='number'||!Number.isInteger(ref)||ref<0||ref>=table.length)throw Error();return table[ref];};
  const user=read((table[0] as {user:unknown}).user);
  if(user===null)return {state:'signed-out'};
  if(!user||typeof user!=='object'||Array.isArray(user)||!('personId' in user))return {state:'unavailable'};
  const id=read((user as {personId:unknown}).personId);
  if(typeof id!=='string'||!id.trim()||id.length>256)return {state:'unavailable'};
  return {state:'authenticated',identity:id};
 }catch{return {state:'unavailable'};}
}

// Value-free structure of the current Alaska page, for adapter repair only. Reads
// tag names and a few attributes; never an input's value or checked state, cookies,
// storage, account text or the query string. Words in labels and the title are
// kept only from a fixed vocabulary of control words; anything else is replaced by
// its length, so no name or account detail can leave the page.
export function alaskaPageStructure():PageStructure {
 const words=new Set(('sign in log out continue next submit back edit show hide password forgot your create account an remember me with google apple facebook use '+
  'code verify send resend other another try method cancel close menu search flights mileage plan member number email username or and the a to of new reset help skip '+
  'not now yes no ok accept agree cookies manage preferences alaska airlines atmos rewards profile keep stay signed go enter start login trip book deals my trips check '+
  'join free here want for is this device phone text message call verification security sms authenticator app passkey log-in sign-in on up guest by as').split(' '));
 const vocab=(raw:string,max:number)=>{
  const parts=raw.replace(/\s+/g,' ').trim().split(' ').filter(Boolean);
  return parts.map(w=>{const plain=w.toLowerCase().replace(/[^a-z-]/g,'');return plain&&words.has(plain)?plain:'['+Math.min(w.length,99)+']';}).join(' ').slice(0,max);
 };
 const attr=(v:string|null,max=40)=>{
  if(!v)return '';
  const clean=v.replace(/[^A-Za-z0-9_:.\-]/g,'').slice(0,max);
  return /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_\-]{16,}$/.test(clean)?':id':clean;
 };
 const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
 const label=(e:Element):string=>{
  const aria=e.getAttribute('aria-label');if(aria)return vocab(aria,48);
  if(e instanceof HTMLInputElement){
   if(e.type==='submit'||e.type==='button')return vocab(e.getAttribute('value')??'',48);
   const own=e.id?document.querySelector(`label[for="${CSS.escape(e.id)}"]`):null;
   const wrap=own??e.closest('label');return wrap?vocab(wrap.textContent??'',48):'';
  }
  if(e instanceof HTMLButtonElement||e.getAttribute('role')==='button'||e instanceof HTMLAnchorElement)return vocab(e.textContent??'',48);
  return '';
 };
 const control=(e:Element):StructureControl=>({
  tag:e.tagName.toLowerCase().slice(0,16),type:attr(e.getAttribute('type'),16),autocomplete:attr(e.getAttribute('autocomplete')),
  name:attr(e.getAttribute('name')),id:attr(e.id),role:attr(e.getAttribute('role'),24),label:label(e),
  flags:[visible(e)?'v':'',e.hasAttribute('required')?'r':'',e.hasAttribute('readonly')?'o':'',e.hasAttribute('disabled')?'d':'',e.closest('[aria-hidden="true"]')?'a':''].join(''),
 });
 const fields='input,select,textarea,button,[role="button"],[role="checkbox"],[role="combobox"]';
 const forms=[...document.querySelectorAll('form')].slice(0,4).map(f=>({
  sameOrigin:(()=>{try{return new URL(f.getAttribute('action')||location.href,location.href).origin===location.origin;}catch{return false;}})(),
  method:attr(f.getAttribute('method'),8),controls:[...f.querySelectorAll(fields)].slice(0,14).map(control),
 }));
 const signWords=/sign|log|continue|next|account|profile|menu/i;
 const loose=[...document.querySelectorAll(fields+',a')].filter(e=>!e.closest('form')&&visible(e)&&
  (e.tagName!=='A'&&e.tagName!=='BUTTON'&&e.getAttribute('role')!=='button'||signWords.test(e.textContent??'')||signWords.test(e.getAttribute('aria-label')??''))).slice(0,12).map(control);
 const frames=[...document.querySelectorAll('iframe')].slice(0,6).map(f=>{
  const src=f.getAttribute('src');if(!src||src==='about:blank')return 'blank';
  try{const o=new URL(src,location.href).origin;return o===location.origin?'same':/^https:\/\/[a-z0-9.-]*alaskaair\.com$/.test(o)?'alaska':'other';}catch{return 'other';}
 });
 let shadowHosts=0;for(const e of document.querySelectorAll('*'))if(e.shadowRoot)shadowHosts=Math.min(99,shadowHosts+1);
 const path=location.pathname.split('/').map(p=>/^(?=.*\d)[A-Za-z0-9_\-]{12,}$/.test(p)?':id':p.replace(/[^A-Za-z0-9_.\-]/g,'')).join('/').slice(0,80);
 const out:PageStructure={origin:location.origin==='https://www.alaskaair.com'?'www':location.origin==='https://auth0.alaskaair.com'?'auth0':'other',path,title:vocab(document.title,48),
  forms,loose,frames,shadowHosts,readyState:document.readyState.slice(0,16)};
 // The reply must fit the host's small control frame: drop loose controls, then the
 // last controls of the largest form, until it does.
 while(JSON.stringify(out).length>6000){
  if(out.loose.length){out.loose.pop();continue;}
  const largest=[...out.forms].sort((x,y)=>y.controls.length-x.controls.length)[0];
  if(!largest?.controls.length)break;largest.controls.pop();
 }
 return out;
}
