import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {hiltonSubmitCheckReasons} from '../src/hotel/recovery-protocol.js';

function serialized(file:string,name:string){
 const {code}=transformSync(fs.readFileSync(new URL('../src/hotel/'+file,import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120',keepNames:false});
 const context=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(code,context);
 return vm.runInContext('module.exports.'+name+'.toString()',context) as string;
}
const pageSource=serialized('recovery-page.ts','hiltonRecoveryPage');
const submitSource=serialized('recovery-page.ts','hiltonRecoverySubmit');
const observerSource=serialized('recovery-observer.ts','hiltonRecoveryObserver');
const bridgeSource=serialized('recovery-observer.ts','hiltonRecoveryBridge');

// A DOM model for serialized-function regression; no browser or site request.
// Selectors are evaluated against elements rather than returning canned arrays.
class Element extends EventTarget {
 children:Element[]=[];parent:Element|undefined;connected=true;hidden=false;disabled=false;readOnly=false;clicks=0;onEvent:(event:Event)=>void=()=>{};
 constructor(readonly tag:string,readonly attrs:Record<string,string>={},public textContent=''){super();}
 append(child:Element){this.children.push(child);child.parent=this;return child;}
 get isConnected():boolean{return this.connected&&(!this.parent||this.parent.isConnected);}
 get form():Element|null{return this.tag==='form'?this:this.parent?.form??null;}
 getClientRects(){return this.hidden?[]:[{}];}
 getAttribute(name:string){return this.attrs[name]??null;}
 matches(selector:string):boolean{
  if(selector===':disabled')return this.disabled||this.parent?.matches(':disabled')===true;
  const tag=selector.match(/^[a-z0-9]+/i)?.[0];if(tag&&this.tag!==tag)return false;
  for(const match of selector.matchAll(/\[([^\]=* ]+)(\*?=)?(?:"([^"]*)"|([^\] ]+))?( i)?\]/g)){
   const value=this.getAttribute(match[1]!);if(value===null)return false;
   if(match[2]){let a=value,b=match[3]??match[4]??'';if(match[5]){a=a.toLowerCase();b=b.toLowerCase();}if(match[2]==='*='?!a.includes(b):a!==b)return false;}
  }
  return true;
 }
 querySelectorAll<T extends Element=Element>(selector:string):T[]{return this.children.flatMap(child=>[...(selector.split(',').some(part=>child.matches(part.trim()))?[child as T]:[]),...child.querySelectorAll<T>(selector)]);}
 querySelector(selector:string){return this.querySelectorAll(selector)[0]??null;}
 override dispatchEvent(event:Event){this.onEvent(event);return super.dispatchEvent(event);}
 click(){this.clicks++;const event=new Event('click',{cancelable:true});if(this.dispatchEvent(event)&&this.tag==='button'&&this.getAttribute('type')==='submit'&&this.form instanceof Form)this.form.requestSubmit(this);}
}
class Input extends Element {private stored='';valid=true;get value(){return this.stored;}set value(value:string){this.stored=value;}get validity(){return {valid:this.valid};}}
// Submission model: window capture → form (target) → page root (React-like) →
// window bubble, honoring stopPropagation/stopImmediatePropagation. A submit whose
// default is still not prevented afterwards counts as a native submission.
type WindowListener={type:string;listener:(event:Event)=>void;capture:boolean};
class Form extends Element {
 submissions=0;nativeSubmissions=0;submitter:Element|undefined;emitSubmit=true;
 windowListeners:WindowListener[]=[];rootHandlers:((event:Event)=>void)[]=[];windowObject:unknown;
 constructor(){super('form');}
 requestSubmit(button:Element){
  this.submissions++;this.submitter=button;if(!this.emitSubmit)return;
  const event=new Event('submit',{cancelable:true});let stopped=false,immediate=false;
  const stop=event.stopPropagation.bind(event),stopNow=event.stopImmediatePropagation.bind(event);
  Object.defineProperty(event,'target',{value:this});
  Object.defineProperty(event,'stopPropagation',{value:()=>{stopped=true;stop();}});
  Object.defineProperty(event,'stopImmediatePropagation',{value:()=>{stopped=true;immediate=true;stopNow();}});
  const atWindow=(capture:boolean)=>{for(const entry of this.windowListeners.filter(value=>value.type==='submit'&&value.capture===capture)){entry.listener.call(this.windowObject,event);if(immediate)return;}};
  atWindow(true);
  if(!stopped){this.dispatchEvent(event);if(!stopped)for(const handler of this.rootHandlers){handler(event);if(immediate)break;}if(!stopped)atWindow(false);}
  if(!event.defaultPrevented)this.nativeSubmissions++;
 }
}
class ErrorReport extends Event {}
function formFixture(){
 const document=new Element('document') as Element&{title:string;baseURI:string};document.title='Hilton Honors Login';document.baseURI='https://www.hilton.com/en/hilton-honors/login/';
 const form=document.append(new Form()) as Form;
 const username=form.append(new Input('input',{name:'username',type:'text'})) as Input;
 const password=form.append(new Input('input',{name:'password',type:'password'})) as Input;
 const submit=form.append(new Element('button',{type:'submit'},'Sign In'));
 const location={origin:'https://www.hilton.com',pathname:'/en/hilton-honors/login/',href:document.baseURI};
 // The page's attached React handler, as `hiltonLoginShape` detects it.
 Object.defineProperty(form,'__reactProps$synthetic',{value:{onSubmit(){}},enumerable:true,configurable:true});
 // Window-level listeners are recorded here so the submission model can run them.
 const listeners=form.windowListeners;
 class WindowTarget {
  addEventListener(type:string,listener:(event:Event)=>void,capture=false){listeners.push({type,listener,capture:!!capture});}
  removeEventListener(type:string,listener:(event:Event)=>void,capture=false){const index=listeners.findIndex(value=>value.type===type&&value.listener===listener&&value.capture===!!capture);if(index>=0)listeners.splice(index,1);}
 }
 const context=vm.createContext({document,location,URL,Event,ErrorEvent:ErrorReport,EventTarget:WindowTarget,HTMLInputElement:Input,HTMLFormElement:Form,HTMLElement:Element,getComputedStyle:()=>({visibility:'visible'})});vm.runInContext('window=globalThis;window.top=window',context);
 const windowObject=vm.runInContext('window',context);form.windowObject=windowObject;
 // Synchronously report a handler error to window `error` listeners, as a browser does.
 const reportError=()=>{const event=new ErrorReport('error');Object.defineProperty(event,'target',{value:windowObject});for(const entry of listeners.filter(value=>value.type==='error'))entry.listener.call(windowObject,event);};
 const run=vm.runInContext('('+pageSource+')',context) as (action:string,credential?:{username:string;password:string})=>string;
 const submitRun=vm.runInContext('('+submitSource+')',context) as (mode?:'check'|'submit')=>string;
 return {document,form,username,password,submit,location,context,run,submitRun,listeners,windowObject,reportError};
}
test('serialized Hilton form fills in ISOLATED and submits once through native button click in MAIN',()=>{
 const f=formFixture(),events:string[]=[];f.username.onEvent=e=>events.push('username:'+e.type);f.password.onEvent=e=>events.push('password:'+e.type);
 assert.equal(f.run('inspect'),'ready');assert.equal(f.username.value,'');
 const credential={username:'synthetic-member',password:'synthetic-secret'};
 assert.equal(f.run('fill',credential),'filled');assert.equal(f.submit.clicks,0);assert.equal(f.form.submissions,0);
 assert.deepEqual(events,['username:input','username:change','password:input','password:change']);
 assert.equal(f.username.value,'synthetic-member');assert.equal(f.password.value,'synthetic-secret');assert.deepEqual(credential,{username:'',password:''});
 f.form.addEventListener('submit',event=>event.preventDefault());
 assert.equal(f.submitRun('check'),'ready');assert.equal(f.submit.clicks,0);
 assert.equal(f.submitRun(),'submit-dispatched');assert.equal(f.submit.clicks,1);assert.equal(f.form.submissions,1);assert.equal(f.form.submitter,f.submit);
 assert.equal(f.form.nativeSubmissions,0);assert.deepEqual(f.listeners,[],'guard listeners are removed');
 assert.equal(f.run('clear'),'ready');assert.equal(f.password.value,'');
});
test('untrusted origins, paths, frames, actions, targets and disabled/ambiguous forms cannot receive credentials',()=>{
 const cases=[
  (f:ReturnType<typeof formFixture>)=>{f.location.origin='https://other.example';},
  (f:ReturnType<typeof formFixture>)=>{f.location.pathname='/other/';},
  (f:ReturnType<typeof formFixture>)=>{vm.runInContext('window.top={}',f.context);},
  (f:ReturnType<typeof formFixture>)=>{f.form.attrs.action='https://other.example/submit';},
  (f:ReturnType<typeof formFixture>)=>{f.form.attrs.target='_blank';},
  (f:ReturnType<typeof formFixture>)=>{f.submit.attrs.formaction='https://other.example/submit';},
  (f:ReturnType<typeof formFixture>)=>{f.submit.attrs.formtarget='other-frame';},
  (f:ReturnType<typeof formFixture>)=>{f.document.baseURI='https://other.example/';f.form.attrs.action='relative';},
  (f:ReturnType<typeof formFixture>)=>{f.document.append(new Element('base',{target:'_blank'}));},
  (f:ReturnType<typeof formFixture>)=>{f.username.readOnly=true;},
  (f:ReturnType<typeof formFixture>)=>{f.password.disabled=true;},
  (f:ReturnType<typeof formFixture>)=>{f.form.disabled=true;},
  (f:ReturnType<typeof formFixture>)=>{f.submit.disabled=true;},
  (f:ReturnType<typeof formFixture>)=>{f.form.append(new Input('input',{name:'username',type:'text'}));},
  (f:ReturnType<typeof formFixture>)=>{f.document.append(new Input('input',{name:'other',type:'password'}));},
  (f:ReturnType<typeof formFixture>)=>{f.form.append(new Element('button',{type:'submit'},'Sign In'));},
 ];
 for(const change of cases){const f=formFixture();change(f);const credential={username:'synthetic-user',password:'synthetic-password'};
  assert.equal(f.run('fill',credential),'unknown-page');assert.equal(f.username.value,'');assert.equal(f.password.value,'');assert.equal(f.submit.clicks,0);assert.deepEqual(credential,{username:'',password:''});}
});
test('synchronous input handlers replacing elements or changing actions stop before the next field/submit',()=>{
 for(const phase of ['username','password'])for(const change of ['replace','action','target','origin','value']){
  const f=formFixture();let once=false;
  f[phase as 'username'|'password'].onEvent=()=>{
   if(once)return;once=true;
   if(change==='replace'){const old=f.password;old.connected=false;f.form.children=f.form.children.filter(e=>e!==old);f.form.append(new Input('input',{name:'password',type:'password'}));}
   if(change==='action')f.form.attrs.action='https://other.example';
   if(change==='target')f.submit.attrs.formtarget='_blank';
   if(change==='origin')f.location.origin='https://other.example';
   if(change==='value')f.username.value='changed';
  };
  const result=f.run('fill',{username:'synthetic-user',password:'synthetic-password'});
  assert.equal(result,'unknown-page');assert.equal(f.submit.clicks,0);assert.equal(result.includes('synthetic'),false);
 }
});
test('only explicit visible challenge markers hand over; refusals are terminal and neither fills',()=>{
 for(const [tag,attrs,text,expected] of [
  ['input',{autocomplete:'one-time-code'},'','challenge'],['iframe',{title:'Security CAPTCHA'},'','challenge'],
  ['h1',{},'Verify your identity','challenge'],['h1',{},'Access Denied','access-denied'],
 ] as [string,Record<string,string>,string,string][]){
  const f=formFixture();f.document.append(new Element(tag,attrs,text));assert.equal(f.run('fill',{username:'synthetic-user',password:'synthetic-password'}),expected);assert.equal(f.submit.clicks,0);assert.equal(f.password.value,'');
 }
 const f=formFixture();f.document.title='Hilton Page Reference Code';assert.equal(f.run('inspect'),'access-denied');
});
test('main-world submit refuses changed context, empty values and own method overrides',()=>{
 const mutations=[
  (f:ReturnType<typeof formFixture>)=>{f.location.pathname='/other/';},
  (f:ReturnType<typeof formFixture>)=>{f.form.attrs.action='https://other.example/';},
  (f:ReturnType<typeof formFixture>)=>{f.form.attrs.target='_blank';},
  (f:ReturnType<typeof formFixture>)=>{f.submit.disabled=true;},
  (f:ReturnType<typeof formFixture>)=>{f.form.append(new Input('input',{name:'password',type:'password'}));},
  (f:ReturnType<typeof formFixture>)=>{Object.defineProperty(f.form,'requestSubmit',{value:()=>{throw Error();}});},
  (f:ReturnType<typeof formFixture>)=>{Object.defineProperty(f.submit,'click',{value:()=>{throw Error();}});},
  (f:ReturnType<typeof formFixture>)=>{Object.defineProperty(f.username,'validity',{value:{valid:true}});},
  (f:ReturnType<typeof formFixture>)=>{f.password.value='';},
 ];
 for(const mutate of mutations){const f=formFixture();assert.equal(f.run('fill',{username:'synthetic-user',password:'synthetic-password'}),'filled');mutate(f);assert.equal(f.submitRun(),'unknown-page');assert.equal(f.form.submissions,0);}
});
test('main-world submit reports native validation and a missing submit event without claiming a request',()=>{
 const invalid=formFixture();invalid.password.valid=false;assert.equal(invalid.run('fill',{username:'synthetic-user',password:'synthetic-password'}),'filled');
 assert.equal(invalid.submitRun(),'native-invalid');assert.equal(invalid.form.submissions,0);
 const blocked=formFixture();assert.equal(blocked.run('fill',{username:'synthetic-user',password:'synthetic-password'}),'filled');
 blocked.form.emitSubmit=false;
 assert.equal(blocked.submitRun(),'submit-not-reached');assert.equal(blocked.form.submissions,1);
 const unhandled=formFixture();assert.equal(unhandled.run('fill',{username:'synthetic-user',password:'synthetic-password'}),'filled');
 // Neutral: our own cancellation is never evidence that the page handled it.
 assert.equal(unhandled.submitRun(),'submit-dispatched');assert.equal(unhandled.form.submissions,1);assert.equal(unhandled.form.nativeSubmissions,0);
});

const filled=()=>{const f=formFixture();assert.equal(f.run('fill',{username:'synthetic-user',password:'synthetic-password'}),'filled');return f;};
test('v12 readiness requires the attached page handler and never clicks',()=>{
 const f=filled();delete (f.form as unknown as Record<string,unknown>)['__reactProps$synthetic'];
 assert.equal(f.submitRun('check'),'handler-pending');assert.equal(f.submitRun(),'unknown-page');assert.equal(f.submit.clicks,0);assert.equal(f.form.submissions,0);
 const g=filled();assert.equal(g.submitRun('check'),'ready');assert.equal(g.submit.clicks,0);assert.equal(g.password.value,'synthetic-password','check keeps the filled values');
});
test('v16 check mode names each failed click precondition while submit mode keeps its former results',()=>{
 const cases:[string,(f:ReturnType<typeof formFixture>)=>void,string][]=[
  ['route',f=>{f.location.pathname='/other/';},'unknown-page'],
  ['form-count',f=>{const other=f.document.append(new Form()) as Form;other.append(new Input('input',{name:'username',type:'text'}));},'unknown-page'],
  ['form-target',f=>{f.form.attrs.target='_blank';},'unknown-page'],
  ['control-count',f=>{f.form.append(new Input('input',{name:'password',type:'password'}));},'unknown-page'],
  ['control-form',f=>{Object.defineProperty(f.username,'form',{value:null,configurable:true});},'unknown-page'],
  ['control-disabled',f=>{f.submit.disabled=true;},'unknown-page'],
  ['button-target',f=>{f.submit.attrs.formtarget='other-frame';},'unknown-page'],
  ['own-override',f=>{Object.defineProperty(f.form,'requestSubmit',{value:()=>{throw Error('PRIVATE');}});},'unknown-page'],
  ['empty-value',f=>{f.password.value='';},'unknown-page'],
  ['native-invalid',f=>{f.password.valid=false;},'native-invalid'],
  ['handler-pending',f=>{delete (f.form as unknown as Record<string,unknown>)['__reactProps$synthetic'];},'unknown-page'],
  ['exception',f=>{vm.runInContext('getComputedStyle=()=>{throw Error("PRIVATE style failure")}',f.context);},'unknown-page'],
 ];
 for(const [reason,mutate,submitted] of cases){
  const f=filled();mutate(f);
  const checked=f.submitRun('check');assert.equal(checked,reason);assert.equal(f.submit.clicks,0,reason);
  assert.ok((hiltonSubmitCheckReasons as readonly string[]).includes(checked),reason);assert.doesNotMatch(checked,/PRIVATE|synthetic/);
  assert.equal(f.submitRun(),submitted,reason+': submit mode unchanged');assert.equal(f.form.submissions,0,reason);
 }
 // A missing prototype method is its own reason; restore the shared fake afterwards.
 const descriptor=Object.getOwnPropertyDescriptor(Element.prototype,'click')!;
 try{delete (Element.prototype as unknown as Record<string,unknown>).click;const f=filled();assert.equal(f.submitRun('check'),'prototype');assert.equal(f.submitRun(),'unknown-page');}
 finally{Object.defineProperty(Element.prototype,'click',descriptor);}
});
test('v12 guard cancels native submission even when page handlers stop propagation',()=>{
 for(const where of ['target-stop','target-stop-immediate','root-stop','root-stop-immediate','none'] as const){
  const f=filled();let handled=0;
  if(where.startsWith('target'))f.form.addEventListener('submit',event=>{handled++;if(where==='target-stop')event.stopPropagation();else event.stopImmediatePropagation();});
  else f.form.rootHandlers.push(event=>{handled++;if(where==='root-stop')event.stopPropagation();else if(where==='root-stop-immediate')event.stopImmediatePropagation();});
  assert.equal(f.submitRun(),'submit-dispatched',where);assert.equal(handled,1,'the page handler still runs');
  assert.equal(f.form.nativeSubmissions,0,where);assert.deepEqual(f.listeners,[]);
 }
});
test('v12 guard ignores unrelated forms and is removed after an exception',()=>{
 const f=filled(),other=f.document.append(new Form()) as Form;other.windowListeners=f.form.windowListeners;other.windowObject=f.windowObject;
 // Another form submitting during the click is not cancelled by the scoped guard.
 f.submit.onEvent=event=>{if(event.type==='click')other.requestSubmit(f.submit);};
 assert.equal(f.submitRun(),'submit-dispatched');assert.equal(other.nativeSubmissions,1);assert.equal(f.form.nativeSubmissions,0);assert.deepEqual(f.listeners,[]);
 const g=filled();g.submit.onEvent=event=>{if(event.type==='click')throw Error('page failure');};
 assert.equal(g.submitRun(),'unknown-page');assert.deepEqual(g.listeners,[],'listeners removed in finally');
});
test('v12 counts a handler error without its message and keeps it neutral',()=>{
 const f=filled();f.form.rootHandlers.push(()=>f.reportError());
 assert.equal(f.submitRun(),'submit-dispatched-error');assert.equal(f.form.nativeSubmissions,0);
 // Errors outside the click are not counted.
 const g=filled();g.reportError();assert.equal(g.submitRun(),'submit-dispatched');
});
test('v12 residual: an earlier window-capture listener stopping immediate propagation bypasses the guard',()=>{
 const f=filled();f.form.windowListeners.push({type:'submit',listener:event=>event.stopImmediatePropagation(),capture:true});
 // Documented, not hidden: the guard never sees the event, so it reports not reached.
 assert.equal(f.submitRun(),'submit-not-reached');assert.equal(f.form.nativeSubmissions,1);
});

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
