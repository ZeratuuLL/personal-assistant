import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {ihgRecoveryPage} from '../src/hotel/providers/ihg/account-page.js';
import {ihgHomeURL} from '../src/hotel/providers/ihg/account-page.js';

async function fixture(html:string,run:(window:any,submit:HTMLInputElement)=>Promise<void>,url=ihgHomeURL){
 const dom=new JSDOM(html,{url}),window=dom.window,submit=window.document.querySelector('input[type="submit"]') as HTMLInputElement;
 window.HTMLElement.prototype.getClientRects=function(){return this.closest('[hidden]')?[]:[{}] as any;};
 const before=new Map<string,PropertyDescriptor|undefined>();
 for(const [key,value] of Object.entries({window,document:window.document,location:window.location,getComputedStyle:window.getComputedStyle.bind(window),HTMLInputElement:window.HTMLInputElement,HTMLElement:window.HTMLElement,Event:window.Event})){
  before.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 try{await run(window,submit);}finally{for(const [key,value] of before){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}window.close();}
}
const form=(extra='')=>`<form id="gigya-login-form"><input name="username" type="text"><input name="password" type="password"><input type="submit" value="Sign In">${extra}</form>`;

test('IHG fixed Gigya form fills the two saved fields and submits once',async()=>fixture(form(),async(window,submit)=>{
 window.gigya={accounts:{login(){}}};let clicks=0;submit.addEventListener('click',event=>{event.preventDefault();clicks++;});
 assert.equal(await ihgRecoveryPage(ihgHomeURL,'inspect'),'ready');const credential={username:'synthetic-user',password:'synthetic-secret'};
 assert.equal(await ihgRecoveryPage(ihgHomeURL,'fill-submit',credential),'submitted');assert.equal(clicks,1);assert.deepEqual(credential,{username:'',password:''});
 assert.equal((window.document.querySelector('[name=username]') as HTMLInputElement).value,'synthetic-user');
}));

test('IHG recovery fails closed on untrusted, ambiguous, changed or SDK-less forms',async()=>{
 for(const [html,url,prepare] of [
  [form(),'https://www.ihg.com/hotels/us/en/reservation?changed=1',(w:any)=>{w.gigya={accounts:{login(){}}};}],
  [form('<input type="password">'),ihgHomeURL,(w:any)=>{w.gigya={accounts:{login(){}}};}],
  [form().replace('id="gigya-login-form"','id="other"'),ihgHomeURL,(w:any)=>{w.gigya={accounts:{login(){}}};}],
  [form().replace('<form ','<form action="https://other.example/" '),ihgHomeURL,(w:any)=>{w.gigya={accounts:{login(){}}};}],
  [form(),ihgHomeURL,(_w:any)=>{}],
 ] as [string,string,(window:any)=>void][])await fixture(html,async(window,submit)=>{
  prepare(window);let clicks=0;submit?.addEventListener('click',()=>clicks++);const credential={username:'u',password:'p'};
  assert.equal(await ihgRecoveryPage(ihgHomeURL,'fill-submit',credential),'unknown-page');assert.equal(clicks,0);assert.deepEqual(credential,{username:'',password:''});
 },url);
});

test('IHG explicit challenge, denial and rejection are classified before fill',async()=>{
 for(const [extra,expected] of [['<input autocomplete="one-time-code">','challenge'],['<h1>Access Denied</h1>','access-denied'],['<div role="alert">Incorrect password</div>','credential-rejected']] as const)await fixture(form()+extra,async window=>{
  window.gigya={accounts:{login(){}}};const credential={username:'u',password:'p'};assert.equal(await ihgRecoveryPage(ihgHomeURL,'fill-submit',credential),expected);assert.deepEqual(credential,{username:'',password:''});
 });
});

test('IHG SDK-only background document performs one bounded login call without a rendered form',async()=>fixture('<main></main>',async window=>{
 let calls=0,payload:any;window.gigya={accounts:{login(value:any){calls++;payload=value;queueMicrotask(()=>value.callback({errorCode:0}));}}};
 assert.equal(await ihgRecoveryPage(ihgHomeURL,'inspect'),'ready');const credential={username:'synthetic-user',password:'synthetic-secret'};
 assert.equal(await ihgRecoveryPage(ihgHomeURL,'fill-submit',credential),'submitted');assert.equal(calls,1);assert.deepEqual(credential,{username:'',password:''});assert.equal(payload.loginID,'');assert.equal(payload.password,'');
}));

// After `accounts.login` is called or the submit click starts, nothing but the
// site's acknowledgment is `submitted`, and nothing claims that no dispatch happened.
test('IHG SDK login without an acknowledgment is submission-unknown, never a no-dispatch state',async()=>{
 for(const [name,login] of [
  ['error code',(value:any)=>{queueMicrotask(()=>value.callback({errorCode:403042}));}],
  ['malformed callback',(value:any)=>{queueMicrotask(()=>value.callback(null));}],
  ['throws after the call',()=>{throw Error('synthetic SDK failure');}],
  ['no callback',()=>{}],
 ] as const)await fixture('<main></main>',async window=>{
  let calls=0,payload:any;window.gigya={accounts:{login(value:any){calls++;payload=value;login(value);}}};const credential={username:'synthetic-user',password:'synthetic-secret'};
  assert.equal(await ihgRecoveryPage(ihgHomeURL,'fill-submit',credential),'submission-unknown',name);assert.equal(calls,1,name);
  assert.deepEqual(credential,{username:'',password:''});assert.equal(payload.loginID,'');assert.equal(payload.password,'');
 });
});

test('IHG native submit click that throws after its effect is submission-unknown',async()=>fixture(form(),async(window,submit)=>{
 window.gigya={accounts:{login(){}}};let clicks=0;submit.addEventListener('click',event=>{event.preventDefault();clicks++;});
 const click=window.HTMLElement.prototype.click;window.HTMLElement.prototype.click=function(this:HTMLElement){click.call(this);throw Error('synthetic native failure');};
 const credential={username:'synthetic-user',password:'synthetic-secret'};
 assert.equal(await ihgRecoveryPage(ihgHomeURL,'fill-submit',credential),'submission-unknown');assert.equal(clicks,1);assert.deepEqual(credential,{username:'',password:''});
}));
