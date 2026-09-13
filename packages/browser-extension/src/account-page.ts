import type {AccountSource,PageState,FormShape,IdentityDiagnostic,IdentityEndpointDiagnostic,AccountMenuDiagnostic} from './account-protocol.js';
export type PageAction='inspect'|'open-login'|'sign-out'|'identifier'|'password'|'select-account';
export type PageInspection={state:PageState;formShape:FormShape|null};
export type {PageState} from './account-protocol.js';
// Serialized into the owned tab's isolated world: no module variables or arbitrary selectors.
// Credentials are arguments only for the one fixed submission action; never returned or retained.
export function accountPage(source:AccountSource,operation:PageAction|'inspect-shape'|'remembered-proof'|'remembered-password',credential?:{username:string;password:string}|null,remembered?:{salt:string;identityDigest?:string;password?:string}):PageState|PageInspection|Promise<string|PageInspection|null> {
 const action=operation==='inspect-shape'||operation==='remembered-proof'||operation==='remembered-password'?'inspect':operation;
 const modal='idp-login-authentication-screen form #login-content-body ';
 const usernameSelector=source==='delta'?
  'input#userId-input[autocomplete="username"],'+modal+'idp-input#userId input#userId:not([type]),'+modal+'idp-input#userId input#userId[type="text"]':
  'input#MPIDEmailField';
 const passwordSelector=source==='united'?
  '[class*="app-components-Ciam-styles__innerContainer"] input[type="password"]:not([autocomplete="new-password"])':
  'input[type="password"][autocomplete="current-password"],input#password-input[type="password"],'+modal+'idp-input#password input#password[type="password"]:not([autocomplete="new-password"])';
 const inspectState=():PageState=>{
 const allowed=source==='delta'?['https://www.delta.com','https://signin.delta.com']:['https://www.united.com'];
 if(!allowed.includes(location.origin))return 'unknown';
 const visible=(e:Element):boolean=>e.getClientRects().length>0 && getComputedStyle(e).visibility!=='hidden' && getComputedStyle(e).display!=='none';
 const text=(e:Element):string=>(e.textContent??'').replace(/\s+/g,' ').trim();
 const controls=(pattern:RegExp):HTMLElement[]=>[...document.querySelectorAll<HTMLElement>('button,a,[role="button"]')].filter(e=>visible(e)&&pattern.test(text(e)));
 const alerts=[...document.querySelectorAll('[role="alert"],.error-message,[aria-live="assertive"]')].filter(visible).map(text).join(' ').slice(0,8000);
 // An incorrect OTP remains an interactive verification step: the human can correct it.
 if([...document.querySelectorAll('input[autocomplete="one-time-code"],input[name="otp"]')].some(visible))return 'verification-required';
 if(/incorrect|invalid (?:password|credentials)|password.{0,20}incorrect|account.{0,20}locked/i.test(alerts))return 'credential-rejected';
 if(/something went wrong|try again later|temporarily unavailable|unable to sign in/i.test(alerts))return 'site-error';
 // Only actual interactive challenge controls; an invisible SDK iframe alone is not a challenge.
 if([...document.querySelectorAll('input[autocomplete="one-time-code"],input[name="otp"],iframe[title*="challenge" i]')].some(visible) ||
    /(?:enter|send).{0,30}(?:verification|security|one.time) code|verify (?:it.s|your identity)|complete the captcha/i.test(alerts))return 'verification-required';
 const logout=controls(/^(?:sign out|log out)$/i);
 if(action==='sign-out'){
  if(logout.length!==1)return 'unknown';
  const e=logout[0]!;
  if(e instanceof HTMLAnchorElement && new URL(e.href,location.href).origin!==location.origin)return 'unknown';
  e.click();return 'submitted';
 }
 const signIn=controls(/^(?:sign in|log in)$/i);
 const users=[...document.querySelectorAll<HTMLInputElement>(usernameSelector)];
 const username=users.filter(visible);

 const passwords=[...document.querySelectorAll<HTMLInputElement>(passwordSelector)].filter(visible);
 if(username.length>1||passwords.length>1||[...document.querySelectorAll('input[type="password"]')].filter(visible).length!==passwords.length)return 'unknown';
 const legacyUsers=source==='united'?[...document.querySelectorAll<HTMLInputElement>('input#MPNumber')].filter(visible):[];
 if(legacyUsers.length>1||legacyUsers.length&&username.length)return 'unknown';
 const password=passwords[0],legacyUser=legacyUsers[0],user=username[0]??legacyUser;
 if(source==='united'&&password&&username.length)return 'unknown';
 if(password?.disabled||password?.readOnly||user?.disabled||user?.readOnly)return 'unknown';
 const target=password??user;
 if(!target){
  let entry:HTMLButtonElement|undefined;
  if(source==='delta'&&location.origin==='https://www.delta.com'&&location.pathname==='/'&&logout.length===0&&
     ![...document.querySelectorAll('input')].some(e=>visible(e)&&(e.type==='password'||e.autocomplete==='username'))){
   const entries=[...document.querySelectorAll<HTMLButtonElement>('#login-trigger')].filter(visible);
   const candidate=entries[0];
   if(entries.length===1&&candidate instanceof HTMLButtonElement&&!candidate.disabled&&candidate.getAttribute('aria-disabled')!=='true'&&
      candidate.matches('idp-login #mach-core-login-button-container button#login-trigger[role="button"][data-acdl-name="log in"]')&&
      /^log in$/i.test(text(candidate))&&/^log in, opens in new popup$/i.test(candidate.getAttribute('aria-label')??''))entry=candidate;
  }
  if(action==='open-login'){
   if(source==='delta'){if(!entry)return 'unknown';entry.click();return 'submitted';}
   if(signIn.length!==1)return 'unknown';signIn[0]!.click();return 'submitted';
  }
  return logout.length===1?'signed-in':entry?'login-entry':'unknown';
 }
 if(action==='open-login')return 'unknown';
 // The United password contract must stay inside its observed CIAM component.
 if(source==='united' && !target.closest('[class*="app-components-Ciam-styles__innerContainer"]'))return 'unknown';
 const form=target.form;
 if(!form || !visible(form) || new URL(form.action||location.href,location.href).origin!==location.origin || form.target&&form.target!=='_self')return 'unknown';
 if(password && user && password.form!==user.form)return 'unknown';
 const modalField=source==='delta'&&!!target.closest('idp-login-authentication-screen');
 if(modalField&&(!user||!password||!user.closest('idp-login-authentication-screen')||!password.closest('idp-login-authentication-screen')||
    [...form.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea')].some(e=>visible(e)&&e.required&&e!==user&&e!==password)))return 'unknown';
 if(form.querySelector('input[autocomplete="new-password"]') || /create (?:an )?account|reset password|change password/i.test(form.getAttribute('aria-label')??''))return 'unknown';
 const submits=[...form.querySelectorAll<HTMLButtonElement|HTMLInputElement>('button,input[type="submit"]')].filter(e=>visible(e)&&!e.disabled &&
  /^(?:sign in|log in|continue)$/i.test(e instanceof HTMLInputElement?e.value:text(e)));
 if(submits.length!==1)return 'unknown';
 // The legacy combined form is a distinct public CIAM component. Never treat
 // MPNumber alone as the modern identifier step or adopt a remembered identity.
 const sectionSelector='section[class*="app-components-Ciam-Password-styles__container"]';
 const displaySelector='[class*="app-components-Ciam-MPDisplay-styles__mpSwitch"]';
 if(legacyUser){
  const containers=[...document.querySelectorAll('[class*="app-components-Ciam-styles__innerContainer"]')].filter(visible);
  const container=containers[0],sections=container?[...container.querySelectorAll(sectionSelector)].filter(visible):[];
  const section=sections[0];
  if(!password||containers.length!==1||sections.length!==1||form.parentElement!==section||
     !form.contains(legacyUser)||!form.contains(password)||legacyUser.type!=='text'||
     legacyUser.autocomplete!=='username'||!legacyUser.required||legacyUser.maxLength!==11||
     [...container!.querySelectorAll('form')].filter(visible).length!==1||
     [...section!.querySelectorAll(displaySelector)].some(visible))return 'unknown';
  const fields=[...container!.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea')].filter(visible);
  if(fields.some(e=>e!==legacyUser&&e!==password&&!(e instanceof HTMLInputElement&&
     (e.type==='checkbox'&&e.name==='rememberMe'||e.type==='submit'||e.type==='button'))))return 'unknown';
 }
 const state=legacyUser?'credentials':password?'password':'identifier';
 if(action==='select-account'){
  if(source!=='united'||state!=='password'||user)return 'unknown';
  const containers=[...document.querySelectorAll('[class*="app-components-Ciam-styles__innerContainer"]')].filter(visible);
  if(containers.length!==1||!containers[0]!.contains(form))return 'unknown';
  // Never inspect the remembered username or fill a password during selection.
  // Returning password means this is a recognized form with no usable reset.
  const switches=[...document.querySelectorAll<HTMLButtonElement>('button#switch-account-button')].filter(visible);
  const button=switches[0];
  if(switches.length!==1||!button||button.type!=='button'||button.disabled||
     button.getAttribute('aria-disabled')==='true'||text(button)!=='Switch accounts')return 'password';
  const inForm=button.form===form&&form.contains(button);
  const sections=[...containers[0]!.querySelectorAll(sectionSelector)].filter(visible),section=sections[0];
  const displays=section?[...section.children].filter(e=>e.matches(displaySelector)&&visible(e)):[];
  const outsideForm=button.form===null&&button.closest('form')===null&&sections.length===1&&
   form.parentElement===section&&displays.length===1&&displays[0]!.contains(button)&&
   [...containers[0]!.querySelectorAll('form')].filter(visible).length===1&&
   [...containers[0]!.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea')].filter(visible).every(e=>
    e===password||e instanceof HTMLInputElement&&(e.type==='checkbox'&&e.name==='rememberMe'||e.type==='submit'||e.type==='button'));
  if(!inForm&&!outsideForm)return 'password';
  button.click();return 'submitted';
 }
 if(action==='inspect')return state;
 if((action==='password'&&!password)||(action==='identifier'&&password)||!credential)return 'unknown';
 if(legacyUser&&action==='password'&&!/^(?:[A-Za-z0-9]{8}|[A-Za-z0-9]{11})$/.test(credential.username))return 'credential-field-unusable';
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
 if(!setter)return 'unknown';
 const fill=(input:HTMLInputElement,value:string)=>{setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));};
 if(user)fill(user,credential.username);
 // Input handlers can replace the form. Revalidate the combined contract before
 // password entry and again before submit, without reading any remembered value.
 const sameCombined=()=>accountPage('united','inspect')==='credentials'&&legacyUser!.isConnected&&
  password!.isConnected&&form.contains(legacyUser!)&&form.contains(password!)&&submits[0]!.isConnected&&form.contains(submits[0]!);
 if(legacyUser&&!sameCombined())return 'unknown';
 if(action==='password')fill(password!,credential.password);
 if(legacyUser&&!sameCombined())return 'unknown';
 submits[0]!.click();return 'submitted';
 };
 const inspectShape=():FormShape|null=>{
  const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
  const origin=source==='delta'?['https://www.delta.com','https://signin.delta.com']:['https://www.united.com'];
  if(!origin.includes(location.origin))return null;
  const containers=source==='united'?[...document.querySelectorAll('[class*="app-components-Ciam-styles__innerContainer"]')].filter(visible):[document];
  if(containers.length!==1)return null;
  const scope=containers[0]!;
  const byId=[...scope.querySelectorAll<HTMLInputElement>(source==='delta'?'input#userId-input,'+modal+'idp-input#userId input#userId':'input#MPIDEmailField,input#MPNumber')].filter(visible);
  const combined=source==='united'&&inspectState()==='credentials';
  const matchedUser=byId.filter(e=>e.matches(usernameSelector)||combined&&e.matches('input#MPNumber[autocomplete="username"]'));
  const allPassword=[...scope.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible);
  const matchedPassword=allPassword.filter(e=>e.matches(passwordSelector));
  const target=byId[0]??allPassword[0];const form=target?.form;
  if(!form||!visible(form))return null;
  const user=byId.filter(e=>e.form===form),knownUser=matchedUser.filter(e=>e.form===form);
  const password=allPassword.filter(e=>e.form===form),knownPassword=matchedPassword.filter(e=>e.form===form);
  const controls=[...form.querySelectorAll<HTMLButtonElement|HTMLInputElement>('button,input[type="submit"]')].filter(e=>visible(e)&&/^(?:sign in|log in|continue)$/i.test((e instanceof HTMLInputElement?e.value:e.textContent??'').replace(/\s+/g,' ').trim()));
  const invalid=[...form.querySelectorAll<HTMLInputElement>('input')].filter(e=>visible(e)&&e.required&&!e.validity.valid).length;
  const alerts=[...scope.querySelectorAll('[role="alert"],.error-message,[aria-live="assertive"]')].filter(visible).map(e=>e.textContent??'').join(' ').slice(0,8000);
  // Known United CIAM errors are not always marked as alerts. Only their finite
  // classification survives; input values and page text are never returned.
  const errorText=source==='united'?(scope.textContent??'').slice(0,8000):alerts;
  const providerError:FormShape['providerError']=/incorrect|invalid (?:password|credentials)|account.{0,20}locked/i.test(errorText)?'credential-rejected':
   /something went wrong|try again later|temporarily unavailable|unable to sign in/i.test(errorText)?'site-error':
   /(?:verification|security|one.time) code|verify (?:it.s|your identity)|complete the captcha/i.test(errorText)?'verification':
   /required|please enter|cannot be blank/i.test(alerts)?'required':'none';
  return {
   usernameSelector:user.length>1?'multiple':knownUser.length===1?'matched':user.length===1?'id-only':'absent',
   passwordSelector:password.length>1?'multiple':knownPassword.length===1?'matched':password.length===1?'type-only':'absent',
   submit:controls.length>1?'multiple':controls.length===0?'missing':controls[0]!.disabled?'disabled':'ready',
   requiredInvalid:Math.min(8,invalid),providerError,
  };
 };
 // Both remembered operations share these exact selectors and element checks.
 // Only visible text from the known value paragraph is read; never hidden inputs.
 const rememberedTarget=()=>{
  if(source!=='united'||inspectState()!=='password')return null;
  const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
  const containers=[...document.querySelectorAll('[class*="app-components-Ciam-styles__innerContainer"]')].filter(visible);
  if(containers.length!==1)return null;
  const container=containers[0]!;
  const sections=[...container.querySelectorAll('section[class*="app-components-Ciam-Password-styles__container"]')].filter(visible);
  const forms=[...container.querySelectorAll('form')].filter(visible);
  const section=sections[0],form=forms[0];
  if(sections.length!==1||forms.length!==1||!form||form.parentElement!==section)return null;
  const displays=[...container.querySelectorAll('[class*="app-components-Ciam-MPDisplay-styles__mpSwitch"]')].filter(visible),display=displays[0];
  if(displays.length!==1||!display||!(form.contains(display)||display.parentElement===section))return null;
  const wrappers=[...display.querySelectorAll('[class*="app-components-Ciam-MPDisplay-styles__mpNumberWrapper"]')].filter(visible),wrapper=wrappers[0];
  if(wrappers.length!==1||!wrapper||wrapper.children.length!==2)return null;
  const label=wrapper.children[0]!,value=wrapper.children[1]!;
  if(label.tagName!=='P'||value.tagName!=='P'||!visible(label)||!visible(value)||value.children.length!==0)return null;
  const target=value.textContent??'';
  if(!/^(?:[A-Za-z0-9]{8}|[A-Za-z0-9]{11})$/.test(target))return null;
  const password=form.querySelector<HTMLInputElement>(passwordSelector);
  if(!password||password.form!==form||!visible(password))return null;
  const fields=[...container.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea')].filter(visible);
  if(fields.some(e=>e!==password&&!(e instanceof HTMLInputElement&&(e.type==='checkbox'&&e.name==='rememberMe'||e.type==='submit'||e.type==='button'))))return null;
  const submits=[...form.querySelectorAll<HTMLButtonElement|HTMLInputElement>('button,input[type="submit"]')].filter(e=>visible(e)&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&/^(?:sign in|log in|continue)$/i.test((e instanceof HTMLInputElement?e.value:e.textContent??'').replace(/\s+/g,' ').trim()));
  const submit=submits[0];
  if(submits.length!==1||!submit||submit.form!==form||submit.type!=='submit')return null;
  return {target,elements:[container,section!,form,display,wrapper,label,value,password,submit],password,submit};
 };
 const sameRemembered=(a:NonNullable<ReturnType<typeof rememberedTarget>>,b:ReturnType<typeof rememberedTarget>)=>
  !!b&&a.target===b.target&&a.elements.every((e,i)=>e.isConnected&&e===b.elements[i]);
 if(operation==='remembered-proof'||operation==='remembered-password')return (async()=>{
  const failed=operation==='remembered-proof'?null:'unknown';
  if(!remembered||!/^[a-f0-9]{64}$/.test(remembered.salt))return failed;
  if(operation==='remembered-password'&&(!/^[a-f0-9]{64}$/.test(remembered.identityDigest??'')||typeof remembered.password!=='string'||!remembered.password))return failed;
  const before=rememberedTarget();if(!before)return failed;
  let digest:string;
  try{
   // Byte-identical to matchesAccount/account-binding, tested across runtimes.
   // This function is serialized by Chrome and cannot capture imported helpers.
   const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(remembered.salt+'\0'+before.target));
   digest=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
  }catch{return failed;}
  if(!sameRemembered(before,rememberedTarget()))return failed;
  if(operation==='remembered-proof')return digest;
  let different=0;for(let i=0;i<64;i++)different|=digest.charCodeAt(i)^remembered.identityDigest!.charCodeAt(i);
  if(different)return failed;
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(!setter)return failed;
  setter.call(before.password,remembered.password);
  before.password.dispatchEvent(new Event('input',{bubbles:true}));
  before.password.dispatchEvent(new Event('change',{bubbles:true}));
  if(!sameRemembered(before,rememberedTarget()))return failed;
  before.submit.click();return 'submitted';
 })();
 const state=inspectState();
 return operation==='inspect-shape'?{state,formShape:inspectShape()}:state;
}
// Installed before submitting the password. The website retains ownership of its
// SDK and authenticated requests. Only this one endpoint's required fields survive.
type IdentityObservation={state:'authenticated';identity:string}|{state:'signed-out'|'unavailable'};
export function airlineIdentity(source:AccountSource,action:'diagnose'):Promise<IdentityDiagnostic>;
export function airlineIdentity(source:AccountSource,action:'install'|'read'|'observe'|'remove'):Promise<IdentityObservation>;
export async function airlineIdentity(source:AccountSource,action:'install'|'read'|'observe'|'remove'|'diagnose'):Promise<IdentityObservation|IdentityDiagnostic> {
 const empty=():IdentityEndpointDiagnostic=>({endpoint:'none',transport:'unobserved',identityState:'unavailable',travelers:'absent'});
 if(action==='diagnose'){
  const key=source==='delta'?'__personalAssistantDeltaDashboard':'__personalAssistantUnitedProfile';
  const d=(window as unknown as Record<string,{diagnostic?:IdentityDiagnostic}>)[key]?.diagnostic;
  return d?{passive:{...d.passive},direct:{...d.direct}}:{passive:empty(),direct:empty()};
 }
 if(location.origin!==(source==='delta'?'https://www.delta.com':'https://www.united.com'))return {state:'unavailable'};
 const key=source==='delta'?'__personalAssistantDeltaDashboard':'__personalAssistantUnitedProfile';
 type Store={diagnostic:IdentityDiagnostic;identity:string|null;observedAt:number;signedOut:boolean;fetch:typeof fetch;remove:()=>void};
 const root=window as unknown as Record<string,unknown>;
 const endpoint=location.origin+(source==='delta'?'/login/login/getDashBrdData':'/xapi/myunited/User/profile');
 const reduce=(value:unknown):{state:'authenticated';identity:string}|{state:'signed-out'|'unavailable'}=>{
  if(!value||typeof value!=='object')return {state:'unavailable'};
  const v=value as Record<string,unknown>;
  if(source==='united'){
   if(!v.data||typeof v.data!=='object'||Array.isArray(v.data))return {state:'unavailable'};
   const profile=(v.data as Record<string,unknown>).profile;
   if(!profile||typeof profile!=='object'||Array.isArray(profile))return {state:'unavailable'};
   const travelers=(profile as Record<string,unknown>).Travelers;
   if(!Array.isArray(travelers)||travelers.length!==1||!travelers[0]||typeof travelers[0]!=='object'||Array.isArray(travelers[0]))return {state:'unavailable'};
   const id=travelers[0].MileagePlusId;
   return typeof id==='string'&&id.trim()===id&&id.length>0&&id.length<=256&&!/[\u0000-\u001f\u007f]/.test(id)?{state:'authenticated',identity:id}:{state:'unavailable'};
  }
  if(v.loggedIn===true && typeof v.smNumber==='string' && v.smNumber.trim() && v.smNumber.length<=256 && !/[\u0000-\u001f\u007f]/.test(v.smNumber))return {state:'authenticated',identity:v.smNumber};
  return {state:v.loggedIn===false?'signed-out':'unavailable'};
 };
 const json=async(response:Response):Promise<unknown>=>{
  const reader=response.body?.getReader();if(!reader)return null;
  const chunks:Uint8Array[]=[];let size=0;
  try {while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>131072){await reader.cancel();return null;}chunks.push(part.value);}}
  finally {reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return JSON.parse(new TextDecoder().decode(bytes));
 };
 let store=root[key] as Store|undefined;
 const note=(channel:'passive'|'direct',transport:IdentityEndpointDiagnostic['transport'],value?:unknown,identityState:IdentityEndpointDiagnostic['identityState']='unavailable',endpoint:IdentityEndpointDiagnostic['endpoint']=channel==='direct'?(source==='united'?'profile':'dashboard'):'none')=>{
  if(!store)return;
  const travelers=source==='united'&&(value as any)?.data?.profile?.Travelers;
  store.diagnostic[channel]={endpoint,transport,identityState,travelers:!Array.isArray(travelers)?'absent':travelers.length===0?'zero':travelers.length===1?'one':'multiple'};
 };
 if(action==='remove'){store?.remove();return {state:'unavailable'};}
 if(action==='install'){
  if(store)return {state:'unavailable'};
  const originalFetch=window.fetch;const originalOpen=XMLHttpRequest.prototype.open;const originalSend=XMLHttpRequest.prototype.send;
  const requests=new WeakMap<XMLHttpRequest,IdentityEndpointDiagnostic['endpoint']>();
  const record=(value:unknown,endpoint:IdentityEndpointDiagnostic['endpoint'])=>{const v=reduce(value);note('passive','ok',value,v.state,endpoint);if(v.state==='authenticated'){store!.identity=v.identity;store!.observedAt=Date.now();store!.signedOut=false;}else if(v.state==='signed-out'){store!.identity=null;store!.signedOut=true;}};
  const matching=(url:string,method:string)=>{try{
   const target=new URL(url,location.href).href;
   return source==='delta'?(target===endpoint&&method==='POST'?'dashboard':'none'):
    target===endpoint&&method==='GET'?'profile':target===location.origin+'/xapi/auth/signin'&&method==='POST'?'signin':'none';
  }catch{return 'none';}};
  const wrapper:typeof fetch=async function(this:Window,input,init){
   const match=matching(typeof input==='string'?input:input instanceof URL?input.href:input.url,(init?.method??(input instanceof Request?input.method:'GET')).toUpperCase());
   let response:Response;try{response=await originalFetch.call(this,input,init);}catch(error){if(match!=='none')note('passive','network-error',undefined,'unavailable',match);throw error;}
   if(match!=='none'){if(!response.ok)note('passive','http-error',undefined,'unavailable',match);else {const clone=response.clone();void json(clone).then(v=>{if(v===null)note('passive','parse-error',undefined,'unavailable',match);else record(v,match);}).catch(()=>{note('passive','parse-error',undefined,'unavailable',match);});}}
   return response;
  };
  const open:typeof XMLHttpRequest.prototype.open=function(this:XMLHttpRequest,method:string,url:string|URL,...rest:any[]){const matched=matching(String(url),method.toUpperCase());if(matched!=='none')requests.set(this,matched);else requests.delete(this);return (originalOpen as Function).call(this,method,url,...rest);};
  const send:typeof XMLHttpRequest.prototype.send=function(this:XMLHttpRequest,body){const matched=requests.get(this);if(matched){
   this.addEventListener('error',()=>note('passive','network-error',undefined,'unavailable',matched),{once:true});
   this.addEventListener('load',()=>{try{
    if(this.status!==200){note('passive','http-error',undefined,'unavailable',matched);return;}
    if(this.responseType==='json'&&this.response!==null&&JSON.stringify(this.response).length<=131072)record(this.response,matched);
    else if((this.responseType===''||this.responseType==='text')&&this.responseText.length<=131072)record(JSON.parse(this.responseText),matched);
    else note('passive','parse-error',undefined,'unavailable',matched);
   }catch{note('passive','parse-error',undefined,'unavailable',matched);}},{once:true});
  }return originalSend.call(this,body);};
  store={diagnostic:{passive:empty(),direct:empty()},identity:null,observedAt:0,signedOut:false,fetch:originalFetch,remove:()=>{if(window.fetch===wrapper)window.fetch=originalFetch;if(XMLHttpRequest.prototype.open===open)XMLHttpRequest.prototype.open=originalOpen;if(XMLHttpRequest.prototype.send===send)XMLHttpRequest.prototype.send=originalSend;delete root[key];}};
  root[key]=store;window.fetch=wrapper;XMLHttpRequest.prototype.open=open;XMLHttpRequest.prototype.send=send;
  return {state:'unavailable'};
 }
 const observed=():{state:'authenticated';identity:string}|{state:'signed-out'|'unavailable'}=>{
  if(store?.identity && Date.now()-store.observedAt<=15000){const identity=store.identity;store.identity=null;return {state:'authenticated',identity};}
  return {state:store?.signedOut?'signed-out':'unavailable'};
 };
 const before=observed();
 if(action==='observe'||before.state==='authenticated')return before;
 let direct:{state:'authenticated';identity:string}|{state:'signed-out'|'unavailable'}={state:'unavailable'};
 try {
  // Observe only website requests. A cold probe must neither impersonate the
  // SDK's request nor erase an authenticated response captured concurrently.
  const response=await (store?.fetch??window.fetch).call(window,endpoint,{...(source==='delta'?{method:'POST',headers:{'content-type':'application/json'},body:'{}'}:{method:'GET'}),credentials:'include',signal:AbortSignal.timeout(4000)});
  if(response.ok){try{const value=await json(response);direct=reduce(value);note('direct',value===null?'parse-error':'ok',value,direct.state);if(direct.state==='authenticated')return direct;}catch{note('direct','parse-error');}}else note('direct','http-error');
 }catch{note('direct','network-error');}
 const after=observed();
 return after.state!=='unavailable'?after:direct;
}

// Diagnostic-only menu action. A greeting or Sign out is never identity proof.
export function unitedAccountMenu():AccountMenuDiagnostic {
 if(location.origin!=='https://www.united.com'||!['/en/us/','/en/us/myunited','/en/us/myunited/'].includes(location.pathname))return 'scope-refused';
 const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
 const text=(e:Element)=>(e.textContent??'').replace(/\s+/g,' ').trim();
 if([...document.querySelectorAll('input#MPIDEmailField,input[type="password"]')].some(visible))return 'form-present';
 const controls=[...document.querySelectorAll('header button,header [role="button"],nav button,nav [role="button"],[role="banner"] button,[role="navigation"] button')].filter(e=>visible(e)&&/^(hi|hello|welcome)\b/i.test(e.getAttribute('aria-label')??text(e)));
 if(!controls.length)return 'no-greeting';if(controls.length!==1)return 'ambiguous';
 const button=controls[0] as HTMLButtonElement;
 if(button.disabled||button.getAttribute('aria-disabled')==='true')return 'scope-refused';
 if(button.getAttribute('aria-expanded')==='true'||[...document.querySelectorAll('button,a,[role="button"]')].some(e=>visible(e)&&/^(?:sign out|log out)$/i.test(text(e))))return 'already-open';
 button.click();return 'menu-opened';
}

// Delta's observed homepage can finish loading with an empty login component.
// This is a broken entry point, never evidence that the account is signed out.
export function deltaLoginEntryUnavailable():boolean {
 if(location.origin!=='https://www.delta.com'||location.pathname!=='/'||document.readyState!=='complete')return false;
 const entry=document.querySelector('idp-root idp-login-wrapper idp-login');
 return !!entry&&entry.children.length===0&&!(entry.textContent??'').trim();
}
