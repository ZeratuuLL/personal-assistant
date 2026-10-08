import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {hiltonPage,hiltonLoginShape,type HiltonInspection} from '../src/hotel/providers/hilton/account-page.js';

const identity='123456789';
const guest=()=>({guest:{hhonors:{hhonorsNumber:identity}}});
async function inspect(client:unknown,options:{signIn?:boolean;password?:boolean;origin?:string;title?:string;app?:boolean;forbidDocumentEvidence?:boolean;assertion?:()=>void}={}):Promise<HiltonInspection>{
 // `password` makes the visible evidence a password field instead of a "Sign in" control.
 const visible=options.password?{getClientRects:()=>[{}],textContent:'',matches:(selector:string)=>selector==='input[type="password"]'}:{getClientRects:()=>[{}],textContent:'Sign in',matches:()=>false};
 const globals:Record<string,unknown>={
  window:{authClient:client},location:{origin:options.origin??'https://www.hilton.com'},
  document:{get title(){assert.notEqual(options.forbidDocumentEvidence,true);return options.title??'Unknown PRIVATE title';},
   querySelector:(selector:string)=>{assert.notEqual(options.forbidDocumentEvidence,true);assert.equal(selector,'script#__NEXT_DATA__,script[src*="/_next/static/"]');return options.app?{}:null;},
   querySelectorAll:(selector:string)=>{
   if(selector==='h1,h2,[role="alert"]')return [];
   assert.equal(selector,'input[type="password"],button,a,[role="button"]');
   return options.signIn?[visible]:[];
  }},getComputedStyle:()=>({visibility:'visible'}),
 };
 const prior=new Map<string,PropertyDescriptor|undefined>();
 for(const [key,value] of Object.entries(globals)){prior.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});}
 try{const result=await hiltonPage();options.assertion?.();return result;}
 finally{for(const [key,value] of prior){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}}
}

test('missing SDK, absent optional method and unresolved SDK state remain distinct pending checks',async()=>{
 for(const client of [undefined,null])assert.deepEqual(await inspect(client),{state:'pending',stage:'sdk-missing'});
 for(const method of [undefined,null])assert.deepEqual(await inspect({getIsLoggedIn:method}),{state:'pending',stage:'login-state-unavailable'});
 let reads=0,calls=0;
 const client={get getIsLoggedIn(){reads++;return function(this:unknown){assert.equal(this,client);calls++;return undefined;};}};
 assert.deepEqual(await inspect(client),{state:'pending',stage:'sdk-pending'});
 assert.equal(reads,1);assert.equal(calls,1);
 assert.deepEqual(await inspect({getIsLoggedIn:()=>false}),{state:'pending',stage:'sdk-pending'});
 // The SDK-false negative names its branch; tabs.inspect stabilizes it.
 assert.deepEqual(await inspect({getIsLoggedIn:()=>false},{signIn:true}),{state:'signed-out',stage:'sdk-false-signin-control'});
 assert.deepEqual(await inspect({getIsLoggedIn:()=>false},{signIn:true,password:true}),{state:'signed-out',stage:'sdk-false-password-field'});
 assert.deepEqual(await inspect({getIsLoggedIn:()=>undefined},{signIn:true}),{state:'pending',stage:'sdk-pending'});
});

test('noncallable methods and thrown login checks retain terminal failures without exporting exception text',async()=>{
 for(const method of [false,1,{}])assert.deepEqual(await inspect({getIsLoggedIn:method}),{state:'site-changed',stage:'login-state-unavailable'});
 for(const client of [{getIsLoggedIn:()=>{throw Error('PRIVATE');}},{get getIsLoggedIn(){throw Error('PRIVATE');}}]){
  assert.deepEqual(await inspect(client),{state:'site-changed',stage:'login-state-error'});
 }
});

test('guest inspection distinguishes absent, accessor, non-native and pending promises without invoking helpers',async()=>{
 const client={getIsLoggedIn:()=>true};
 assert.deepEqual(await inspect(client),{state:'site-changed',stage:'guest-promise-missing'});
 assert.deepEqual(await inspect(Object.defineProperty({...client},'guestInfoPromise',{get(){assert.fail('Guest accessor must not be called');}})),{state:'site-changed',stage:'guest-promise-accessor'});
 const thenable={get then():never{return assert.fail('Unknown promise property must not be read');}};
 class OtherPromise extends Promise<unknown>{}
 for(const value of [undefined,thenable,OtherPromise.resolve(guest())]){
  assert.deepEqual(await inspect({...client,guestInfoPromise:value}),{state:'site-changed',stage:'guest-promise-non-native'});
 }
 assert.deepEqual(await inspect({...client,guestInfoPromise:null}),{state:'pending',stage:'guest-promise-pending'});
 assert.deepEqual(await inspect({...client,guestInfoPromise:Promise.reject(Error('PRIVATE'))}),{state:'network-error',stage:'guest-promise-error'});
});

test('full identity proof still uses only the current native promise and two original method calls',async()=>{
 let reads=0,calls=0;
 const current=Promise.resolve(guest());
 Object.defineProperty(current,'then',{get(){assert.fail('Promise instance accessor must not be called');}});
 const client={guestInfoPromise:current,get getIsLoggedIn(){reads++;return function(this:unknown){assert.equal(this,client);calls++;return true;};},getGuestInfo(){assert.fail('No guest read');},fetchGuestInfo(){assert.fail('No guest fetch');},refreshGuestInfo(){assert.fail('No guest refresh');}};
 assert.deepEqual(await inspect(client),{state:'authenticated',identity});
 assert.equal(reads,2);assert.equal(calls,2);
 assert.deepEqual(await inspect({getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:123456789}}})}),{state:'authenticated',identity});
});

test('missing and malformed identities cannot weaken the full account proof',async()=>{
 for(const number of [undefined,null,'',true,{},'•••• 6789','123','123456789@example.com']){
  assert.deepEqual(await inspect({getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:number}}})}),
   {state:'site-changed',stage:number==null?'member-identity-missing':'member-identity-invalid'});
 }
});

test('post-await origin, SDK, promise and optional-call checks retain their original outcomes',async()=>{
 // After the guest promise resolves, the same rule as the first read applies: a
 // missing method or a non-boolean is pending, and `false` is signed out only with
 // visible sign-in evidence. No extra SDK helper is ever called.
 for(const scenario of ['origin','sdk','sdk-error','promise','missing-promise','accessor','missing-method','null-method','noncallable','throwing','undefined-return','null-return','string-return','promise-return','false-without-evidence','false-with-evidence','still-true'] as const){
  let calls=0;
  const client:any={getIsLoggedIn:()=>{calls++;return true;},getGuestInfo(){assert.fail('No guest read');},fetchGuestInfo(){assert.fail('No guest fetch');},refreshGuestInfo(){assert.fail('No guest refresh');}};
  client.guestInfoPromise=Promise.resolve().then(()=>{
   if(scenario==='origin')(location as any).origin='https://unrelated.example/';
   if(scenario==='sdk')(window as any).authClient={};
   if(scenario==='sdk-error')Object.defineProperty(window,'authClient',{get(){throw Error('PRIVATE');}});
   if(scenario==='promise')client.guestInfoPromise=Promise.resolve(guest());
   if(scenario==='missing-promise')delete client.guestInfoPromise;
   if(scenario==='accessor')Object.defineProperty(client,'guestInfoPromise',{get(){assert.fail('No guest accessor');}});
   if(scenario==='missing-method')delete client.getIsLoggedIn;
   if(scenario==='null-method')client.getIsLoggedIn=null;
   if(scenario==='noncallable')client.getIsLoggedIn=1;
   if(scenario==='throwing')client.getIsLoggedIn=()=>{throw Error('PRIVATE');};
   if(scenario==='undefined-return')client.getIsLoggedIn=()=>undefined;
   if(scenario==='null-return')client.getIsLoggedIn=()=>null;
   if(scenario==='string-return')client.getIsLoggedIn=()=>'true';
   if(scenario==='promise-return')client.getIsLoggedIn=()=>Promise.resolve(true);
   if(scenario==='false-without-evidence'||scenario==='false-with-evidence')client.getIsLoggedIn=()=>false;
   return guest();
  });
  const expected:Record<typeof scenario,HiltonInspection>={
   origin:{state:'site-changed',stage:'origin-mismatch'},sdk:{state:'pending',stage:'sdk-changed'},'sdk-error':{state:'site-changed',stage:'scripting-failure'},promise:{state:'pending',stage:'guest-promise-changed'},
   'missing-promise':{state:'site-changed',stage:'guest-promise-missing'},accessor:{state:'site-changed',stage:'guest-promise-accessor'},
   'missing-method':{state:'pending',stage:'login-state-unavailable'},'null-method':{state:'pending',stage:'login-state-unavailable'},noncallable:{state:'site-changed',stage:'login-state-unavailable'},
   throwing:{state:'site-changed',stage:'login-state-error'},'undefined-return':{state:'pending',stage:'sdk-pending'},'null-return':{state:'pending',stage:'sdk-pending'},
   'string-return':{state:'pending',stage:'sdk-pending'},'promise-return':{state:'pending',stage:'sdk-pending'},
   'false-without-evidence':{state:'pending',stage:'sdk-pending'},'false-with-evidence':{state:'signed-out',stage:'sdk-false-signin-control'},'still-true':{state:'authenticated',identity},
  };
  // Sign-in evidence is visible only where a scenario needs it; the first read
  // returned true, so only the post-await read can consult it.
  assert.deepEqual(await inspect(client,{signIn:scenario==='false-with-evidence'}),expected[scenario],scenario);assert.ok(calls<=2);
 }
 assert.deepEqual(await inspect({getIsLoggedIn(){assert.fail('Wrong origin cannot read SDK');}},{origin:'https://unrelated.example/'}),{state:'site-changed',stage:'origin-mismatch'});
});

test('a post-guest true-to-false read reports the same named negative branch as the first read',async()=>{
 for(const [password,stage] of [[false,'sdk-false-signin-control'],[true,'sdk-false-password-field']] as const){
  let calls=0;const client:any={getIsLoggedIn:()=>{calls++;return true;}};
  client.guestInfoPromise=Promise.resolve().then(()=>{client.getIsLoggedIn=()=>{calls++;return false;};return guest();});
  // The first read is true, so only the post-await read can consult the evidence.
  assert.deepEqual(await inspect(client,{signIn:true,password}),{state:'signed-out',stage},stage);assert.equal(calls,2);
 }
});

test('a failed existing post-await promise descriptor read cannot be mislabeled as a login-method error',async()=>{
 let descriptors=0;
 const client=new Proxy({getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve(guest())},{getOwnPropertyDescriptor(target,key){
  assert.equal(key,'guestInfoPromise');if(++descriptors===2)throw Error('PRIVATE');return Reflect.getOwnPropertyDescriptor(target,key);
 }});
 assert.deepEqual(await inspect(client),{state:'site-changed',stage:'guest-promise-error'});assert.equal(descriptors,2);
});


test('missing SDK reports fixed document classifications without treating a login control as authentication',async()=>{
 const cases=[
  {title:'Hilton Page Reference Code',signIn:true,app:true,stage:'sdk-missing-reference-page'},
  {title:'Hilton Honors Login',signIn:true,app:true,stage:'sdk-missing-login-app'},
  {title:'Hilton Honors Login',signIn:true,app:false,stage:'sdk-missing-login-page'},
  {title:'Hilton Honors Login',signIn:false,app:true,stage:'sdk-missing-app-shell'},
  {title:'Hilton Honors Login',signIn:false,app:false,stage:'sdk-missing'},
  {title:'PRIVATE unknown document',signIn:true,app:true,stage:'sdk-missing-app-shell'},
  {title:'Hilton Page Reference Code PRIVATE',signIn:true,app:false,stage:'sdk-missing'},
  {title:'Hilton Honors Login PRIVATE',signIn:true,app:false,stage:'sdk-missing'},
 ];
 for(const {stage,...options} of cases)for(const client of [undefined,null]){
  const result=await inspect(client,options);
  assert.deepEqual(result,{state:'pending',stage});
  assert.equal(JSON.stringify(result).includes(options.title),false);
 }
});

test('document evidence is never read when the SDK or an untrusted origin already explains the result',async()=>{
 const options={title:'Hilton Page Reference Code',app:true,signIn:true,forbidDocumentEvidence:true};
 assert.deepEqual(await inspect({getIsLoggedIn:()=>false},options),{state:'signed-out',stage:'sdk-false-signin-control'});
 assert.deepEqual(await inspect({getIsLoggedIn:()=>undefined},options),{state:'pending',stage:'sdk-pending'});
 assert.deepEqual(await inspect({},options),{state:'pending',stage:'login-state-unavailable'});
 assert.deepEqual(await inspect({getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve(guest())},options),{state:'authenticated',identity});
 assert.deepEqual(await inspect(undefined,{...options,origin:'https://unrelated.example'}),{state:'site-changed',stage:'origin-mismatch'});
});

test('login shape evidence is closed, value-free, and distinguishes staged forms with terminal priority',()=>{
 const inspectShape=(body:string,ready:'complete'|'interactive'='complete',react=true)=>{
  const dom=new JSDOM('<!doctype html><script id="__NEXT_DATA__"></script>'+body,{url:'https://www.hilton.com/en/hilton-honors/login/?opaque=PRIVATE'});
  Object.defineProperty(dom.window.document,'readyState',{value:ready,configurable:true});
  Object.defineProperty(dom.window.HTMLElement.prototype,'getClientRects',{value(){return [{}];},configurable:true});
  if(react)for(const form of dom.window.document.querySelectorAll('form'))Object.defineProperty(form,'__reactProps$fixture',{value:{onSubmit(){}}});
  const globals:Record<string,unknown>={window:dom.window,document:dom.window.document,location:dom.window.location,HTMLInputElement:dom.window.HTMLInputElement,getComputedStyle:(element:Element)=>({visibility:'visible',display:element.hasAttribute('data-hidden')?'none':'block'})};
  const prior=new Map<string,PropertyDescriptor|undefined>();for(const [key,value] of Object.entries(globals)){prior.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});}
  try{return hiltonLoginShape();}finally{for(const [key,value] of prior){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}dom.window.close();}
 };
 assert.deepEqual(inspectShape('<form><input type="email" name="email" autocomplete="username" value="PRIVATE"><button type="submit">Continue</button></form>'),{shape:'identifier-only',submit:'continue',settled:true});
 assert.deepEqual(inspectShape('<form><input type="email" name="email" autocomplete="username"><input type="password" value="PRIVATE"><button type="submit">Sign in</button></form>'),{shape:'combined',submit:'sign-in',settled:true});
 assert.deepEqual(inspectShape('<form><input type="password" value="PRIVATE"><button type="submit">Sign in</button></form>'),{shape:'password-only',submit:'sign-in',settled:true});
 assert.deepEqual(inspectShape('<form><input type="email" name="email"><button type="submit">Continue</button></form><input autocomplete="one-time-code" value="PRIVATE-OTP">'),{shape:'challenge',submit:'none',settled:true});
 assert.deepEqual(inspectShape('<h1>Access Denied</h1><form><input type="password"><button type="submit">Sign in</button></form>'),{shape:'access-denied',submit:'none',settled:true});
 assert.deepEqual(inspectShape('<form><input type="password"><button type="submit">Sign in</button></form>','interactive'),{shape:'none',submit:'none',settled:false});
 assert.deepEqual(inspectShape('<form><input type="email" name="email" autocomplete="username"><input type="password"><button type="submit">Sign in</button></form>','complete',false),{shape:'combined',submit:'sign-in',settled:false});
 const ambiguous=[
  '<form><input type="email" name="email"><button type="submit" disabled>Continue</button></form>',
  '<form><input type="email" name="email"><button type="submit">Continue</button></form><form><input type="password"><button type="submit">Sign in</button></form>',
  '<form><input type="email" name="email"><button type="submit">Continue</button><input type="submit" value="Next"></form>',
  '<form action="https://unrelated.example/"><input type="email" name="email"><button type="submit">Continue</button></form>',
  '<form><input type="email" name="email"><button type="submit" formaction="https://unrelated.example/">Continue</button></form>',
  '<form target="_blank"><input type="email" name="email"><button type="submit">Continue</button></form>',
  '<form><input type="email" name="email"><button type="submit" formtarget="_blank">Continue</button></form>',
  '<form><input type="email" name="email"><input type="password" data-hidden><button type="submit">Continue</button></form>',
  '<form><input type="email" name="email"><input type="tel" required><button type="submit">Continue</button></form>',
 ];
 for(const body of ambiguous)assert.equal(inspectShape(body).shape,'ambiguous');
});
