import { serializeHotelPage } from './fixtures/hotel-page.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

function serialized(file:string,name:string){
 const source=serializeHotelPage(new URL('../src/hotel/'+file,import.meta.url),name);
 assert.doesNotMatch(source,/__name|kernel\./);
 return source;
}

const observerSource=serialized('providers/hilton/recovery-page.ts','hiltonRecoveryObserver');
const bridgeSource=serialized('providers/hilton/recovery-page.ts','hiltonRecoveryBridge');

const key='a'.repeat(32),endpoint='https://www.hilton.com/en/auth2/api/guest/login/example/';
function observerFixture(body:unknown,status=200){
 const messages:unknown[]=[],events:string[]=[];let fetches=0;
 class XHR extends EventTarget {status=200;responseType='';responseText='';responseURL=endpoint;open(_method:string,_url:string){}send(){}getResponseHeader(){return 'application/json';}}
 class ObserverInput {private stored='synthetic';invalid=false;isConnected=true;form:unknown;constructor(public type:'text'|'email'|'password'){this.form=undefined;}get value(){return this.stored;}set value(value:string){this.stored=value;}getAttribute(name:string){return name==='aria-invalid'&&this.invalid?'true':null;}}
 const user=new ObserverInput('text'),pass=new ObserverInput('password');let currentUser=user,currentPass=pass;
 const form={querySelector:(selector:string)=>selector.includes('username')?currentUser:null,querySelectorAll:(selector:string)=>selector.includes('username')?[currentUser]:selector.includes('password')?[currentPass]:[]};user.form=pass.form=form;
 let extraPassword=false;
 const target=new EventTarget(),document=Object.assign(new EventTarget(),{querySelectorAll:(selector:string):unknown[]=>selector==='form'?[form]:selector==='input[type="password"]'?(extraPassword?[currentPass,new ObserverInput('password')]:[currentPass]):[]}),original=async()=>{fetches++;return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});};
 const diagnostic=(kind:'invalid'|'reset'|'retained'|'detached'|'ambiguous'|'replaced')=>{user.value='synthetic';pass.value='synthetic';user.invalid=kind==='invalid';user.isConnected=pass.isConnected=!['detached','replaced'].includes(kind);extraPassword=kind==='ambiguous';if(kind==='reset')pass.value='';if(kind==='replaced'){currentUser=new ObserverInput('email');currentPass=new ObserverInput('password');currentUser.form=currentPass.form=form;currentPass.value='';}};
 const context=vm.createContext({document,HTMLInputElement:ObserverInput,location:{origin:'https://www.hilton.com',pathname:'/en/hilton-honors/login/',href:'https://www.hilton.com/en/hilton-honors/login/'},URL,Request,Response,TextDecoder,Uint8Array,XMLHttpRequest:XHR,fetch:original,Event,CustomEvent,chrome:{runtime:{sendMessage:async(value:any)=>{messages.push(value);events.push(String(value.state));}}},setTimeout,clearTimeout,
  addEventListener:target.addEventListener.bind(target),removeEventListener:target.removeEventListener.bind(target),dispatchEvent:target.dispatchEvent.bind(target)});
 vm.runInContext('window=globalThis;window.top=window',context);
 const run=vm.runInContext('('+observerSource+')',context),bridge=vm.runInContext('('+bridgeSource+')',context);
 const fetch=(url=endpoint,method='POST')=>vm.runInContext('fetch',context)(url,{method});
 return {context,run,bridge,fetch,messages,events,original,XHR,document,diagnostic,count:()=>fetches};
}
test('serialized observer only reduces the fixed site POST and restores both hooks',async()=>{
 const f=observerFixture({status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789',privateValue:'synthetic-secret'}}});
 assert.equal(f.bridge('install',key),'installed');assert.equal(f.run('install',key),'installed');assert.equal(f.count(),0);
 for(const [url,method] of [[endpoint,'GET'],[endpoint+'?unexpected=1','POST'],[endpoint.replace('www.hilton.com','other.example'),'POST']])await f.fetch(url,method);
 assert.equal(f.run('read',key),'pending');assert.deepEqual(f.messages,[]);
 const response=await f.fetch();assert.equal((await response.json()).status,'CONTINUE');
 assert.equal(f.run('read',key),'accepted');assert.deepEqual(f.messages.map((message:any)=>message.state),['request-observed','accepted']);assert.equal(JSON.stringify(f.messages).includes('synthetic-secret'),false);assert.equal(JSON.stringify(f.messages).includes('123456789'),false);
 assert.equal(f.run('stop',key),'accepted');assert.equal(vm.runInContext('fetch',f.context),f.original);assert.equal(f.bridge('stop',key),'installed');
});
test('accepted reaches the extension before Hilton receives the wrapped response continuation',async()=>{
 const f=observerFixture({status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789'}}});f.bridge('install',key);f.run('install',key);
 const response=await f.fetch().then((value:Response)=>{f.events.push('site-continuation');return value;});await response.json();
 assert.ok(f.events.indexOf('accepted')>=0);assert.ok(f.events.indexOf('accepted')<f.events.indexOf('site-continuation'));f.run('stop',key);f.bridge('stop',key);
});
test('explicit response classes, oversized/malformed bodies and duplicate requests remain finite',async()=>{
 for(const [body,status,expected] of [
  [{status:'CHALLENGE'},200,'challenge'],[{status:'SOL'},200,'challenge'],[{error:{status:'invalid_password'}},401,'credential-rejected'],
  [{error:{status:'invalid_grant'}},200,'credential-rejected'],[{error:{status:'invalid_grant'}},400,'credential-rejected'],[{error:{status:'invalid_grant'}},401,'credential-rejected'],
  ...['invalid_entry','account_locked','account_admin_locked','unauthorized_client','invalid_callback','unknown_error','unexpected_error','sol'].map(value=>[{error:{status:value}},401,'unknown-page'] as [unknown,number,string]),
  [{error:{status:'system_error'}},500,'unknown-page'],[{},403,'access-denied'],[{errors:[{extensions:{code:429}}]},200,'access-denied'],
  [{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'***1234'}}},200,'unknown-page'],[{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789'}},padding:'x'.repeat(66000)},200,'unknown-page'],
 ] as [unknown,number,string][]){const f=observerFixture(body,status);assert.equal(f.run('install',key),'installed');await f.fetch();assert.equal(f.run('read',key),expected);f.run('stop',key);}
 const f=observerFixture({status:'CHALLENGE'});f.run('install',key);await f.fetch();await f.fetch();assert.equal(f.run('read',key),'unknown-page');f.run('stop',key);
});
test('XHR observer never reads request bodies and does not export raw responses',()=>{
 const f=observerFixture({});f.bridge('install',key);f.run('install',key);const xhr=new f.XHR();
 xhr.open('POST',endpoint);xhr.send();xhr.responseText=JSON.stringify({error:{status:'invalid_credentials'},privateValue:'synthetic-secret'});xhr.status=401;xhr.dispatchEvent(new Event('loadend'));
 assert.equal(f.run('read',key),'credential-rejected');assert.equal(JSON.stringify(f.messages).includes('synthetic-secret'),false);f.run('stop',key);f.bridge('stop',key);
});
test('current Hilton invalid_grant rejection is reduced without exporting response values',async()=>{
 const f=observerFixture({error:{status:'invalid_grant'},privateValue:'synthetic-secret'},401);f.bridge('install',key);f.run('install',key);await f.fetch();
 assert.equal(f.run('read',key),'credential-rejected');assert.equal(JSON.stringify(f.messages),JSON.stringify([{type:'hotel-hilton-recovery-observation-v1',key,state:'request-observed'},{type:'hotel-hilton-recovery-observation-v1',key,state:'credential-rejected'}]));assert.equal(JSON.stringify(f.messages).includes('synthetic-secret'),false);f.run('stop',key);f.bridge('stop',key);
});
test('observer stop distinguishes retained submitted controls from one unfinished response without exporting values',async()=>{
 const none=observerFixture({});none.bridge('install',key);none.run('install',key);
 assert.equal(none.run('stop',key),'submit-no-request');assert.deepEqual(none.messages.map((message:any)=>message.state),['submit-no-request']);
 const pending=observerFixture({});vm.runInContext('fetch=()=>new Promise(()=>{})',pending.context);pending.bridge('install',key);pending.run('install',key);
 void pending.fetch();await Promise.resolve();assert.equal(pending.run('read',key),'pending');assert.deepEqual(pending.messages.map((message:any)=>message.state),['request-observed']);
 assert.equal(pending.run('stop',key),'response-unfinished');assert.deepEqual(pending.messages.map((message:any)=>message.state),['request-observed','response-unfinished']);
 assert.equal(JSON.stringify(pending.messages).includes('synthetic'),false);
});
test('observer reduces the fixed Akamai replay signal only when no login request follows',()=>{
 const f=observerFixture({});f.bridge('install',key);f.run('install',key);f.document.dispatchEvent(new Event('akamai-challenge-noreload'));
 assert.equal(f.run('stop',key),'akamai-replay');assert.deepEqual(f.messages.map((message:any)=>message.state),['akamai-replay']);
});
test('observer reports only value-free React invalid, reset, or retained state after a captured submit makes no request',()=>{
 for(const [kind,expected] of [['invalid','rhf-invalid'],['reset','rhf-reset'],['retained','submit-no-request']] as const){
  const f=observerFixture({});f.bridge('install',key);f.run('install',key);f.diagnostic(kind);assert.equal(f.run('stop',key),expected);assert.equal(JSON.stringify(f.messages).includes('synthetic'),false);
 }
});
test('observer refuses detached captured controls and late password ambiguity',()=>{
 for(const kind of ['detached','ambiguous'] as const){const f=observerFixture({});f.bridge('install',key);f.run('install',key);f.diagnostic(kind);assert.equal(f.run('stop',key),'no-request-observed');}
});
test('observer classifies a unique safe React replacement without exposing values',()=>{
 const f=observerFixture({});f.bridge('install',key);f.run('install',key);f.diagnostic('replaced');assert.equal(f.run('stop',key),'rhf-reset');assert.equal(JSON.stringify(f.messages).includes('synthetic'),false);
});
