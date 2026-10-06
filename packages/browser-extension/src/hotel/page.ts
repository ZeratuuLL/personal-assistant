import type {HotelAccountStage,HiltonLoginShape,HiltonLoginSubmit} from './protocol.js';
export type HiltonInspection = {state:'authenticated';identity:string}|{state:'pending';stage:HotelAccountStage}|{state:'signed-out'|'access-denied'|'challenge'|'site-changed'|'network-error';stage?:HotelAccountStage};
export interface HiltonLoginShapeEvidence {shape:HiltonLoginShape;submit:HiltonLoginSubmit;settled:boolean}
// Transitional source alias for the existing tests and callers; both names run
// the same closed classifier and expose no page values.
export type HiltonStableLoginEvidence=HiltonLoginShapeEvidence;

// A closed, value-free classifier used only after the ordinary account reader
// sees Hilton's login application without its JS SDK. Never return field values,
// arbitrary text/title, or URL components.
export function hiltonLoginShape():HiltonLoginShapeEvidence {
 const visible=(element:Element)=>element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden'&&getComputedStyle(element).display!=='none';
 const result=(shape:HiltonLoginShape,submit:HiltonLoginSubmit='none',settled=true):HiltonLoginShapeEvidence=>({shape,submit,settled});
 if(document.readyState!=='complete')return result('none','none',false);
 const refusal=[...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&/^(Access Denied|SOMETHING WENT WRONG)$/i.test((element.textContent??'').trim()));
 if(refusal)return result('access-denied');
 const challenge=[...document.querySelectorAll('input,iframe,[id],[class]')].some(element=>{
  if(!visible(element))return false;
  if(element.matches('input')&&(/one-time-code/i.test(element.getAttribute('autocomplete')??'')||/(otp|verification|security)[-_ ]?code/i.test((element.getAttribute('name')??'')+' '+element.id)))return true;
  const marker=(element.getAttribute('src')??'')+' '+element.id+' '+element.className;
  return /(captcha|challenge|recaptcha|hcaptcha)/i.test(marker);
 });
 if(challenge)return result('challenge');
 let exact=false;try{exact=location.origin==='https://www.hilton.com'&&location.pathname==='/en/hilton-honors/login/';}catch{}
 if(!exact||!document.querySelector('script#__NEXT_DATA__,script[src*="/_next/static/"]'))return result('none');
 const userSelector='input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]';
 const candidates=[...document.querySelectorAll<HTMLFormElement>('form')].filter(form=>visible(form)&&(
  [...form.querySelectorAll(userSelector)].some(visible)||form.querySelector('input[type="password"]')!==null));
 if(candidates.length===0)return result('none');
 if(candidates.length!==1)return result('ambiguous','multiple');
 const form=candidates[0]!;
 const reactSubmitReady=Object.getOwnPropertyNames(form).some(key=>{
  if(!key.startsWith('__reactProps$'))return false;
  const descriptor=Object.getOwnPropertyDescriptor(form,key);
  return !!descriptor&&Object.hasOwn(descriptor,'value')&&!!descriptor.value&&typeof descriptor.value==='object'&&typeof (descriptor.value as {onSubmit?:unknown}).onSubmit==='function';
 });
 const sameOrigin=(raw:string|null)=>{try{return new URL(raw||location.href,document.baseURI).origin==='https://www.hilton.com';}catch{return false;}};
 const ownTarget=(raw:string|null)=>!raw||raw==='_self';
 const controls=[...form.querySelectorAll<HTMLButtonElement|HTMLInputElement>('button[type="submit"],input[type="submit"]')].filter(visible);
 let submit:HiltonLoginSubmit='none';
 if(controls.length>1)submit='multiple';
 else if(controls.length===1){
  const control=controls[0]!,label=(control instanceof HTMLInputElement?control.value:control.textContent??'').replace(/\s+/g,' ').trim();
  if(control.disabled||control.getAttribute('aria-disabled')==='true')submit='disabled';
  else if(/^sign in$/i.test(label))submit='sign-in';
  else if(/^continue$/i.test(label))submit='continue';
  else if(/^next$/i.test(label))submit='next';
  else submit='other';
  if(!sameOrigin(control.getAttribute('formaction')||form.getAttribute('action'))||!ownTarget(control.getAttribute('formtarget')))return result('ambiguous',submit);
 }
 if(!sameOrigin(form.getAttribute('action'))||!ownTarget(form.getAttribute('target'))||!form.getAttribute('target')&&!ownTarget(document.querySelector('base[target]')?.getAttribute('target')??null))return result('ambiguous',submit);
 if(!['sign-in','continue','next'].includes(submit))return result('ambiguous',submit);
 const visibleUsers=[...form.querySelectorAll<HTMLInputElement>(userSelector)].filter(visible);
 const enabledUsers=visibleUsers.filter(input=>!input.disabled&&!input.readOnly&&!input.matches(':disabled'));
 const allText=[...form.querySelectorAll<HTMLInputElement>('input[type="text"],input[type="email"]')].filter(visible);
 const allPasswords=[...form.querySelectorAll<HTMLInputElement>('input[type="password"]')];
 const visiblePasswords=allPasswords.filter(visible),enabledPasswords=visiblePasswords.filter(input=>!input.disabled&&!input.readOnly&&!input.matches(':disabled'));
 if(visibleUsers.length!==allText.length||visibleUsers.length>1||enabledUsers.length>1||visiblePasswords.length>1||enabledPasswords.length>1)return result('ambiguous',submit);
 const allowed=new Set<Element>([...visibleUsers,...visiblePasswords,...controls]);
 const extraRequired=[...form.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea')].filter(element=>visible(element)&&element.required&&!allowed.has(element)&&!(element instanceof HTMLInputElement&&element.type==='checkbox'));
 if(extraRequired.length)return result('ambiguous',submit);
 if(enabledUsers.length===1&&allPasswords.length===0)return result('identifier-only',submit,reactSubmitReady);
 if(enabledUsers.length===1&&allPasswords.length===1&&enabledPasswords.length===1)return result('combined',submit,reactSubmitReady);
 if(enabledUsers.length===0&&visibleUsers.length<=1&&allPasswords.length===1&&enabledPasswords.length===1)return result('password-only',submit,reactSubmitReady);
 return result('ambiguous',submit);
}
export const hiltonStableLoginEvidence=hiltonLoginShape;

// Serialized into a pinned MAIN-world document, with no module closure. Hilton's
// observed AuthClient.getGuestInfo() returns its own guestInfoPromise data field.
// Read that current promise directly: never invoke guest/fetch/refresh helpers,
// and never retain an old guest object across inspections (plan 3.4A-r2).
export async function hiltonPage():Promise<HiltonInspection> {
 if(location.origin!=='https://www.hilton.com')return {state:'site-changed',stage:'origin-mismatch'};
 const visible=(element:Element)=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 if([...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&/^(Access Denied|SOMETHING WENT WRONG)$/i.test((element.textContent??'').trim())))return {state:'access-denied'};
 // Visible sign-in evidence: a password input or an exact "Sign In" control.
 // Shared by both login-state reads so `false` means signed out only with it.
 // The fixed kind (a password field wins) names the negative branch; callers
 // stabilize it before treating it as signed-out.
 const signInEvidence=():'password-field'|'signin-control'|undefined=>{
  const shown=[...document.querySelectorAll('input[type="password"],button,a,[role="button"]')].filter(visible);
  return shown.some(element=>element.matches('input[type="password"]'))?'password-field':shown.some(element=>/^sign in$/i.test((element.textContent??'').trim()))?'signin-control':undefined;
 };
 type Client={getIsLoggedIn?:unknown};
 const scope=window as unknown as {authClient?:Client};
 const client=scope.authClient;
 let loggedIn:unknown,loginStage:HotelAccountStage='sdk-pending';
 try{
  // Read the same optional method once and preserve its receiver. Missing
  // optional calls stay pending; noncallable values still fail immediately.
  const method=client?.getIsLoggedIn;
  if(method===undefined||method===null)loginStage=client==null?'sdk-missing':'login-state-unavailable';
  else if(typeof method!=='function')return {state:'site-changed',stage:'login-state-unavailable'};
  else loggedIn=Reflect.apply(method,client,[]);
 }catch{return {state:'site-changed',stage:'login-state-error'};}
 if(loggedIn!==true){
  // A false value during SDK startup is not, by itself, an expired session.
  const signIn=signInEvidence();
  if(loggedIn===false&&signIn)return {state:'signed-out',stage:signIn==='password-field'?'sdk-false-password-field':'sdk-false-signin-control'};
  if(loginStage==='sdk-missing'){
   // Fixed document facts only: marker presence does not prove script loading,
   // and a reference-page title is not evidence of an HTTP status/challenge.
   const title=document.title;
   if(title==='Hilton Page Reference Code')loginStage='sdk-missing-reference-page';
   else{
    const app=!!document.querySelector('script#__NEXT_DATA__,script[src*="/_next/static/"]');
    if(title==='Hilton Honors Login'&&signIn)loginStage=app?'sdk-missing-login-app':'sdk-missing-login-page';
    else if(app)loginStage='sdk-missing-app-shell';
   }
  }
  return {state:'pending',stage:loginStage};
 }
 if(!client)return {state:'site-changed',stage:'sdk-missing'};
 const descriptor=Object.getOwnPropertyDescriptor(client,'guestInfoPromise');
 if(!descriptor)return {state:'site-changed',stage:'guest-promise-missing'};
 if(!Object.hasOwn(descriptor,'value'))return {state:'site-changed',stage:'guest-promise-accessor'};
 const current=descriptor.value as unknown;
 if(current===null)return {state:'pending',stage:'guest-promise-pending'};
 if(!(current instanceof Promise)||Object.getPrototypeOf(current)!==Promise.prototype)return {state:'site-changed',stage:'guest-promise-non-native'};
 let guest:unknown,timer:ReturnType<typeof setTimeout>|undefined;
 try{
  // Awaiting the SDK's existing promise performs no new guest/auth requests.
  // Using the native then also avoids invoking a per-instance then accessor.
  const cached=new Promise<unknown>((resolve,reject)=>{Promise.prototype.then.call(current,resolve,reject);});
  guest=await Promise.race([cached,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('guest-timeout')),3000);})]);
 }catch{return {state:'network-error',stage:'guest-promise-error'};}finally{clearTimeout(timer);}
 if(location.origin!=='https://www.hilton.com')return {state:'site-changed',stage:'origin-mismatch'};
 let verificationStage:HotelAccountStage='scripting-failure';
 try{
  if(scope.authClient!==client)return {state:'pending',stage:'sdk-changed'};
  verificationStage='login-state-error';
  // Same rule as the first read: a missing method or a non-boolean is pending,
  // and `false` with visible sign-in evidence is the same named negative branch
  // (stabilized by tabs.inspect before it counts as signed-out).
  const method=client.getIsLoggedIn;
  if(method===undefined||method===null)return {state:'pending',stage:'login-state-unavailable'};
  if(typeof method!=='function')return {state:'site-changed',stage:'login-state-unavailable'};
  const confirmed=Reflect.apply(method,client,[]);
  if(confirmed!==true){
   const evidence=confirmed===false?signInEvidence():undefined;
   if(evidence)return {state:'signed-out',stage:evidence==='password-field'?'sdk-false-password-field':'sdk-false-signin-control'};
   return {state:'pending',stage:'sdk-pending'};
  }
  verificationStage='guest-promise-error';
  const after=Object.getOwnPropertyDescriptor(client,'guestInfoPromise');
  if(!after)return {state:'site-changed',stage:'guest-promise-missing'};
  if(!Object.hasOwn(after,'value'))return {state:'site-changed',stage:'guest-promise-accessor'};
  if(after.value!==current)return {state:'pending',stage:'guest-promise-changed'};
 }catch{return {state:'site-changed',stage:verificationStage};}
 const number=(guest as {guest?:{hhonors?:{hhonorsNumber?:unknown}}}|null)?.guest?.hhonors?.hhonorsNumber;
 if(number===undefined||number===null)return {state:'site-changed',stage:'member-identity-missing'};
 if((typeof number!=='string'&&typeof number!=='number')||!/^\d{4,32}$/.test(String(number)))return {state:'site-changed',stage:'member-identity-invalid'};
 return {state:'authenticated',identity:String(number)};
}

// Value-free discovery runs in ISOLATED before every pinned MAIN invocation.
export function hiltonDocument(): 'ready'|'loading'|'untrusted' {
 if(location.origin!=='https://www.hilton.com')return 'untrusted';
 return document.readyState==='interactive'||document.readyState==='complete'?'ready':'loading';
}
// Serialized alone: whether the Hilton document finished loading (`complete`),
// used only to stabilize an SDK-false negative. No page value is read.
export function hiltonDocumentComplete(): 'complete'|'incomplete'|'untrusted' {
 if(location.origin!=='https://www.hilton.com')return 'untrusted';
 return document.readyState==='complete'?'complete':'incomplete';
}
