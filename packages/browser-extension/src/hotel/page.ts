export type HiltonInspection = {state:'authenticated';identity:string}|{state:'signed-out'|'pending'|'access-denied'|'site-changed'|'network-error'};

// Serialized into a pinned MAIN-world document, with no module closure. Hilton's
// observed AuthClient.getGuestInfo() returns its own guestInfoPromise data field.
// Read that current promise directly: never invoke guest/fetch/refresh helpers,
// and never retain an old guest object across inspections (plan 3.4A-r2).
export async function hiltonPage():Promise<HiltonInspection> {
 if(location.origin!=='https://www.hilton.com')return {state:'site-changed'};
 const visible=(element:Element)=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
 if([...document.querySelectorAll('h1,h2,[role="alert"]')].some(element=>visible(element)&&/^(Access Denied|SOMETHING WENT WRONG)$/i.test((element.textContent??'').trim())))return {state:'access-denied'};
 type Client={getIsLoggedIn?:()=>unknown};
 const scope=window as unknown as {authClient?:Client};
 const client=scope.authClient;
 let loggedIn:unknown;try{loggedIn=client?.getIsLoggedIn?.();}catch{return {state:'site-changed'};}
 if(loggedIn!==true){
  // A false value during SDK startup is not, by itself, an expired session.
  const signIn=[...document.querySelectorAll('input[type="password"],button,a,[role="button"]')].some(element=>visible(element)&&(element.matches('input[type="password"]')||/^sign in$/i.test((element.textContent??'').trim())));
  if(loggedIn===false&&signIn)return {state:'signed-out'};
  return {state:'pending'};
 }
 if(!client)return {state:'site-changed'};
 const descriptor=Object.getOwnPropertyDescriptor(client,'guestInfoPromise');
 if(!descriptor||!Object.hasOwn(descriptor,'value'))return {state:'site-changed'};
 const current=descriptor.value as unknown;
 if(current===null)return {state:'pending'};
 if(!(current instanceof Promise)||Object.getPrototypeOf(current)!==Promise.prototype)return {state:'site-changed'};
 let guest:unknown,timer:ReturnType<typeof setTimeout>|undefined;
 try{
  // Awaiting the SDK's existing promise performs no new guest/auth requests.
  // Using the native then also avoids invoking a per-instance then accessor.
  const cached=new Promise<unknown>((resolve,reject)=>{Promise.prototype.then.call(current,resolve,reject);});
  guest=await Promise.race([cached,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('guest-timeout')),3000);})]);
 }catch{return {state:'network-error'};}finally{clearTimeout(timer);}
 if(location.origin!=='https://www.hilton.com')return {state:'site-changed'};
 try{
  if(scope.authClient!==client)return {state:'pending'};
  if(client.getIsLoggedIn?.()!==true)return {state:'signed-out'};
  const after=Object.getOwnPropertyDescriptor(client,'guestInfoPromise');
  if(!after||!Object.hasOwn(after,'value'))return {state:'site-changed'};
  if(after.value!==current)return {state:'pending'};
 }catch{return {state:'site-changed'};}
 const number=(guest as {guest?:{hhonors?:{hhonorsNumber?:unknown}}}|null)?.guest?.hhonors?.hhonorsNumber;
 if((typeof number!=='string'&&typeof number!=='number')||!/^\d{4,32}$/.test(String(number)))return {state:'site-changed'};
 return {state:'authenticated',identity:String(number)};
}

// Value-free discovery runs in ISOLATED before every pinned MAIN invocation.
export function hiltonDocument(): 'ready'|'loading'|'untrusted' {
 if(location.origin!=='https://www.hilton.com')return 'untrusted';
 return document.readyState==='interactive'||document.readyState==='complete'?'ready':'loading';
}
