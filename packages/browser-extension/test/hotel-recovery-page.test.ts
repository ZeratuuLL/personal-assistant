import { serializeHotelPage } from './fixtures/hotel-page.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// The observer is injected into the page, so run it from its serialized source.
const observerSource=serializeHotelPage(new URL('../src/hotel/providers/hilton/recovery-page.ts',import.meta.url),'hiltonRecoveryObserver');

const key='a'.repeat(32),endpoint='https://www.hilton.com/en/auth2/api/guest/login/example/';
function observerFixture(body:unknown,status:number){
 class XHR extends EventTarget {open(){}send(){}}
 const user={},pass={},form={querySelector:()=>user,querySelectorAll:(selector:string)=>[selector.includes('username')?user:pass]};
 const target=new EventTarget(),document=Object.assign(new EventTarget(),{querySelectorAll:(selector:string)=>selector==='form'?[form]:[pass]});
 const reply=async()=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
 const context=vm.createContext({document,location:{origin:'https://www.hilton.com',pathname:'/en/hilton-honors/login/',href:'https://www.hilton.com/en/hilton-honors/login/'},URL,Request,Response,TextDecoder,Uint8Array,XMLHttpRequest:XHR,fetch:reply,Event,CustomEvent,setTimeout,clearTimeout,
  addEventListener:target.addEventListener.bind(target),removeEventListener:target.removeEventListener.bind(target),dispatchEvent:target.dispatchEvent.bind(target)});
 vm.runInContext('window=globalThis;window.top=window',context);
 return {run:vm.runInContext('('+observerSource+')',context),fetch:()=>vm.runInContext('fetch',context)(endpoint,{method:'POST'})};
}
test('Hilton sign-in replies map to challenge, credential-rejected, access-denied or unknown-page',async()=>{
 for(const [body,status,expected] of [
  [{status:'CHALLENGE'},200,'challenge'],[{status:'SOL'},200,'challenge'],[{error:{status:'invalid_password'}},401,'credential-rejected'],
  [{error:{status:'invalid_grant'}},200,'credential-rejected'],[{error:{status:'invalid_grant'}},400,'credential-rejected'],[{error:{status:'invalid_grant'}},401,'credential-rejected'],
  ...['invalid_entry','account_locked','account_admin_locked','unauthorized_client','invalid_callback','unknown_error','unexpected_error','sol'].map(value=>[{error:{status:value}},401,'unknown-page'] as [unknown,number,string]),
  [{error:{status:'system_error'}},500,'unknown-page'],[{},403,'access-denied'],[{errors:[{extensions:{code:429}}]},200,'access-denied'],
  [{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'***1234'}}},200,'unknown-page'],
 ] as [unknown,number,string][]){const f=observerFixture(body,status);assert.equal(f.run('install',key),'installed');await f.fetch();assert.equal(f.run('read',key),expected);f.run('stop',key);}
});
