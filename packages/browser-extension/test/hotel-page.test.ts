import test from 'node:test';
import assert from 'node:assert/strict';
import {hiltonPage,type HiltonInspection} from '../src/hotel/page.js';

const identity='123456789';
const guest=()=>({guest:{hhonors:{hhonorsNumber:identity}}});
async function inspect(client:unknown,options:{signIn?:boolean;origin?:string;title?:string;app?:boolean;forbidDocumentEvidence?:boolean;assertion?:()=>void}={}):Promise<HiltonInspection>{
 const visible={getClientRects:()=>[{}],textContent:'Sign in',matches:()=>false};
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
 assert.deepEqual(await inspect({getIsLoggedIn:()=>false},{signIn:true}),{state:'signed-out'});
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
 for(const scenario of ['origin','sdk','sdk-error','promise','missing-promise','accessor','missing-method','noncallable','throwing','undefined-return','signed-out'] as const){
  let calls=0;
  const client:any={getIsLoggedIn:()=>{calls++;return true;}};
  client.guestInfoPromise=Promise.resolve().then(()=>{
   if(scenario==='origin')(location as any).origin='https://unrelated.example/';
   if(scenario==='sdk')(window as any).authClient={};
   if(scenario==='sdk-error')Object.defineProperty(window,'authClient',{get(){throw Error('PRIVATE');}});
   if(scenario==='promise')client.guestInfoPromise=Promise.resolve(guest());
   if(scenario==='missing-promise')delete client.guestInfoPromise;
   if(scenario==='accessor')Object.defineProperty(client,'guestInfoPromise',{get(){assert.fail('No guest accessor');}});
   if(scenario==='missing-method')delete client.getIsLoggedIn;
   if(scenario==='noncallable')client.getIsLoggedIn=1;
   if(scenario==='throwing')client.getIsLoggedIn=()=>{throw Error('PRIVATE');};
   if(scenario==='undefined-return')client.getIsLoggedIn=()=>undefined;
   if(scenario==='signed-out')client.getIsLoggedIn=()=>false;
   return guest();
  });
  const expected:Record<typeof scenario,HiltonInspection>={
   origin:{state:'site-changed',stage:'origin-mismatch'},sdk:{state:'pending',stage:'sdk-changed'},'sdk-error':{state:'site-changed',stage:'scripting-failure'},promise:{state:'pending',stage:'guest-promise-changed'},
   'missing-promise':{state:'site-changed',stage:'guest-promise-missing'},accessor:{state:'site-changed',stage:'guest-promise-accessor'},
   'missing-method':{state:'signed-out',stage:'login-state-unavailable'},noncallable:{state:'site-changed',stage:'login-state-unavailable'},
   throwing:{state:'site-changed',stage:'login-state-error'},'undefined-return':{state:'signed-out'},'signed-out':{state:'signed-out'},
  };
  assert.deepEqual(await inspect(client),expected[scenario]);assert.ok(calls<=2);
 }
 assert.deepEqual(await inspect({getIsLoggedIn(){assert.fail('Wrong origin cannot read SDK');}},{origin:'https://unrelated.example/'}),{state:'site-changed',stage:'origin-mismatch'});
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
 assert.deepEqual(await inspect({getIsLoggedIn:()=>false},options),{state:'signed-out'});
 assert.deepEqual(await inspect({getIsLoggedIn:()=>undefined},options),{state:'pending',stage:'sdk-pending'});
 assert.deepEqual(await inspect({},options),{state:'pending',stage:'login-state-unavailable'});
 assert.deepEqual(await inspect({getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve(guest())},options),{state:'authenticated',identity});
 assert.deepEqual(await inspect(undefined,{...options,origin:'https://unrelated.example'}),{state:'site-changed',stage:'origin-mismatch'});
});
