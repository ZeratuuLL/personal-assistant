import type {HotelAccountStage} from './protocol.js';
export type HiltonInspection = {state:'authenticated';identity:string}|{state:'pending';stage:HotelAccountStage}|{state:'signed-out'|'access-denied'|'site-changed'|'network-error';stage?:HotelAccountStage};

// Serialized into a pinned MAIN-world document, with no module closure. Hilton's
// observed AuthClient.getGuestInfo() returns its own guestInfoPromise data field.
// Read that current promise directly: never invoke guest/fetch/refresh helpers,
// and never retain an old guest object across inspections (plan 3.4A-r2).
export async function hiltonPage():Promise<HiltonInspection> {
 if(location.origin!=='https://www.hilton.com')return {state:'site-changed',stage:'origin-mismatch'};
 const visible=(element:Element)=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 if([...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&/^(Access Denied|SOMETHING WENT WRONG)$/i.test((element.textContent??'').trim())))return {state:'access-denied'};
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
  const signIn=[...document.querySelectorAll('input[type="password"],button,a,[role="button"]')].some(element=>visible(element)&&(element.matches('input[type="password"]')||/^sign in$/i.test((element.textContent??'').trim())));
  if(loggedIn===false&&signIn)return {state:'signed-out'};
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
  const method=client.getIsLoggedIn;
  if(method===undefined||method===null)return {state:'signed-out',stage:'login-state-unavailable'};
  if(typeof method!=='function')return {state:'site-changed',stage:'login-state-unavailable'};
  if(Reflect.apply(method,client,[])!==true)return {state:'signed-out'};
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
